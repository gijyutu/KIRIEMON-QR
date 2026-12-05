"use strict";

// KIRIEMON QRコード作成ページの処理。
// 入力された文字を検証してひらがなに正規化し、ブラウザー内でQRコードのPNG画像を生成して
// ダイアログに大きく表示する。入力内容をサーバーへ送信することはない。
// QRコードの生成には vendor/qrcodegen-v1.8.0-es6.js の qrcodegen を使う。

// 入力できる文字数の上限。画面のカウンター表示と検証の両方で使う。
const MAX_CHARACTERS = 30;

// QRコードに格納できるUTF-8バイト数の上限。
// 文字数30字以内でも、1文字あたりのバイト数によっては容量を超えることがあるため、
// QRコード生成前に別途チェックする。
const MAX_UTF8_BYTES = 2330;

// 読み取り用の白い余白を上下左右に4セルずつ確保する。
const QUIET_ZONE = 4;

// 同じタブで「使い方」から戻るときに使う一時保存のキー。
const GUIDE_DRAFT_KEY = "kiriemon-qr:guide-draft";

// 文字列をUTF-8のバイト列に変換するためのエンコーダー。
const encoder = new TextEncoder();

// 文字数を「見た目の1文字（書記素）」単位で数えるためのセグメンター。
// 濁点や結合文字を分けて数えてしまわないようにする。
const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

// 半角カタカナと半角の濁点・半濁点を検出するパターン。
const halfwidthKanaPattern = /[\uFF66-\uFF9F]+/gu;

// 全角カタカナ（ァ〜ヶ）を検出するパターン。
// コードポイントを0x30引いて、対応するひらがなにする。
const katakanaPattern = /[\u30A1-\u30F6]/gu;

// 対応文字データベース（kana-db.json）のキー一覧。
// 読み込みが終わるまでは null で、検証と生成ボタンの有効化を保留する。
let kanaKeys = null;

// kana-db.json の中で最も長いキーの書記素数。
// 「きゃ」などの組み合わせを照合するときの上限に使う。
let maxKeyLength = 0;

// IMEで未確定の文字を入力している間は検証と送信を保留する。
let isComposing = false;

// 入力フォーム全体。submitイベントをここで受け取る。
const form = document.querySelector("#qr-form");
// 文字を入力するテキストエリア。
const input = document.querySelector("#qr-text");
// 不正な文字に波線を重ねるための透明レイヤー。
const markers = document.querySelector("#qr-markers");
// 「0 / 30」のように字数を表示するカウンター。
const counter = document.querySelector("#qr-count");
// 入力内容のエラーメッセージを表示する領域。
const error = document.querySelector("#qr-error");
// QRコード生成ボタン。入力が不正なときや空のときは無効化する。
const generateButton = form.querySelector('button[type="submit"]');
// 生成したQRコードを大きく表示するダイアログ。
const dialog = document.querySelector("#qr-dialog");
// ダイアログ内に表示する、入力どおりの文字列。
const caption = document.querySelector("#qr-caption");
// 生成したQRコードのPNG画像。
const image = document.querySelector("#qr-image");
// ダイアログを閉じるボタン。
const close = document.querySelector("#qr-close");

// 入力文字をQRコード格納用のひらがな表現に正規化する。
// 1. 半角カナと半角の濁点・半濁点をNFKCで正規化する。
// 2. 全角カタカナのコードポイントから0x60を引いて、対応するひらがなにする。
// 3. NFCで結合文字を1文字にまとめる。
function toHiragana(value) {
  return value
    .replace(halfwidthKanaPattern, (kana) => kana.normalize("NFKC"))
    .replace(katakanaPattern, (kana) => String.fromCodePoint(kana.codePointAt(0) - 0x60))
    .normalize("NFC");
}

// テキストエリアと同じ文字配置の透明レイヤーに、不正な範囲だけをspanで包んで波線を引く。
// ranges は { start, end } の配列（元の文字列のインデックス）。
function renderInvalidMarkers(source, ranges = []) {
  if (!markers) return;

  // 前回の描画を消してから作り直す。
  markers.replaceChildren();
  let offset = 0;
  for (const range of ranges) {
    // 範囲が前後逆になっている、または空の場合は無視する。
    if (range.start < offset || range.end <= range.start) continue;
    // 範囲の手前までの文字をそのまま置く。
    markers.append(document.createTextNode(source.slice(offset, range.start)));
    // 改行の直前には、折り返し幅を変えない目印を置く。
    const invalidText = source.slice(range.start, range.end);
    for (const part of invalidText.split(/(\r\n|[\r\n])/u)) {
      if (!part) continue;
      const marker = document.createElement("span");
      if (part.startsWith("\r") || part.startsWith("\n")) {
        marker.className = "invalid-break-marker";
        markers.append(marker, document.createTextNode(part));
      } else {
        marker.className = "invalid-marker";
        marker.textContent = part;
        markers.append(marker);
      }
    }
    offset = range.end;
  }
  // 残りの文字を置く。
  markers.append(document.createTextNode(source.slice(offset)));
  // テキストエリアのスクロール位置にレイヤーを合わせる。
  markers.scrollTop = input.scrollTop;
  markers.scrollLeft = input.scrollLeft;
}

// エラー状態を画面全体に反映する。
// message が空ならエラー解除。disabled で生成ボタンの有効・無効を切り替える。
function setInputError(message, disabled = Boolean(message), invalidRanges = []) {
  const wasEmpty = error.textContent.length === 0;
  // スクリーンリーダー向けに aria-invalid も切り替える。
  if (message) {
    input.setAttribute("aria-invalid", "true");
  } else {
    input.removeAttribute("aria-invalid");
  }
  // エラーメッセージが変わったときだけDOMを更新する。
  if (error.textContent !== message) {
    error.textContent = message;
  }
  error.classList.toggle("has-message", Boolean(message));
  generateButton.disabled = disabled;
  renderInvalidMarkers(input.value, invalidRanges);

  // エラーが新しく出たときは、エラー欄が見える位置までスクロールする。
  if (wasEmpty && message && typeof error.scrollIntoView === "function") {
    const behavior = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    error.scrollIntoView({ block: "nearest", behavior });
  }
}

// 末尾から、辞書で照合できない文字が最も少なくなる区切り方を求める。
function findKanaMatchLengths(units) {
  const matchLengths = new Array(units.length).fill(0);
  const unmatchedCounts = new Array(units.length + 1);
  unmatchedCounts[units.length] = 0;

  for (let start = units.length - 1; start >= 0; start--) {
    unmatchedCounts[start] = unmatchedCounts[start + 1];
    // 改行などは報告済みなので、辞書での照合対象から外す。
    if (units[start].handled) continue;
    unmatchedCounts[start]++;

    let candidate = "";
    const limit = Math.min(start + maxKeyLength, units.length);
    for (let end = start; end < limit && !units[end].handled; end++) {
      candidate += units[end].text;
      const remainingUnmatched = unmatchedCounts[end + 1];
      // 照合できない文字数が同じ場合は、長いキーを優先する。
      if (kanaKeys.has(candidate) && remainingUnmatched <= unmatchedCounts[start]) {
        unmatchedCounts[start] = remainingUnmatched;
        matchLengths[start] = end - start + 1;
      }
    }
  }
  return matchLengths;
}

// 入力内容を検証し、QRコードに入れる文字列とエラーメッセージを返す。
// submitted が true のときは、空入力もエラーにする（送信時のチェック用）。
function validateInput(source, submitted = false) {
  const invalidItems = [];
  const invalidRanges = [];
  // 変換後の1文字ごとに、元の入力のどの範囲から来たかを記録する。
  const convertedUnits = [];
  const sourceSegments = Array.from(segmenter.segment(source));

  let position = 0;
  for (const { segment, index } of sourceSegments) {
    position++;
    const sourceStart = index;
    const sourceEnd = index + segment.length;
    // カタカナなどを、QRコード格納用のひらがなに変換する。
    const converted = toHiragana(segment.normalize("NFC"));

    // 改行・タブ・半角ハイフンは、変換前の文字として個別に分かりやすく案内する。
    let label = "";
    if (segment.includes("\n") || segment.includes("\r")) {
      label = "改行";
    } else if (segment.includes("\t")) {
      label = "タブ";
    } else if (segment.includes("-")) {
      label = "半角ハイフン「-」";
    }

    if (label) {
      invalidItems.push({ position, label });
      invalidRanges.push({ start: sourceStart, end: sourceEnd });
    }

    // 1つの入力文字が複数の変換結果になる場合も想定して、1文字ずつ記録する。
    for (const { segment: unit } of segmenter.segment(converted)) {
      convertedUnits.push({
        text: unit,
        sourceStart,
        sourceEnd,
        position,
        // 改行などで既にエラー報告済みの文字は、DBの照合を重ねて行わない。
        handled: Boolean(label),
      });
    }
  }

  const value = convertedUnits.map((unit) => unit.text).join("");
  const length = convertedUnits.length;
  // カウンターを更新し、上限を超えたら赤く表示する。
  counter.textContent = `${length} / ${MAX_CHARACTERS} 字`;
  counter.classList.toggle("over-limit", length > MAX_CHARACTERS);

  // 上限を超えた分（61文字目以降）も波線を引く。
  if (length > MAX_CHARACTERS) {
    const firstOver = convertedUnits[MAX_CHARACTERS];
    if (firstOver) {
      invalidRanges.push({ start: firstOver.sourceStart, end: source.length });
    }
  }

  // 対応文字データベースを読み込めているときだけ、文字の対応を確認する。
  if (kanaKeys) {
    const matchLengths = findKanaMatchLengths(convertedUnits);
    let unitIndex = 0;
    while (unitIndex < convertedUnits.length) {
      const matchedLength = matchLengths[unitIndex];
      if (matchedLength > 0) {
        unitIndex += matchedLength;
        continue;
      }

      const unit = convertedUnits[unitIndex];
      unitIndex++;
      if (unit.handled) continue;

      // データベースに無い文字は、元の入力のどこかを特定してエラーにする。
      const original = source.slice(unit.sourceStart, unit.sourceEnd);
      const isSmallYoon = unit.text === "ゃ" || unit.text === "ゅ" || unit.text === "ょ";
      invalidItems.push({
        position: unit.position,
        label: isSmallYoon ? `小さい「${original}」` : `「${original}」`,
        isSmallYoon,
      });
      invalidRanges.push({ start: unit.sourceStart, end: unit.sourceEnd });
    }
  }

  // 隣接・重複する範囲を1つにまとめて、spanの数を減らす。
  invalidRanges.sort((a, b) => a.start - b.start);
  const mergedRanges = [];
  for (const range of invalidRanges) {
    const previous = mergedRanges.at(-1);
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      mergedRanges.push({ ...range });
    }
  }

  // エラーメッセージを組み立てる。
  const messages = [];
  if (length > MAX_CHARACTERS) {
    messages.push(`${MAX_CHARACTERS + 1}文字目以降は${MAX_CHARACTERS}字の上限を超えています。`);
  }
  if (invalidItems.length > 0) {
    const locations = invalidItems.map(({ position: itemPosition, label }) => `${itemPosition}文字目の${label}`).join("、");
    const hasHyphen = invalidItems.some(({ label }) => label.includes("半角ハイフン"));
    const hasSmallYoon = invalidItems.some(({ isSmallYoon }) => isSmallYoon);
    const hint = hasHyphen
      ? "長音は「ー」を入力してください。"
      : hasSmallYoon
        ? "小さい「ゃ・ゅ・ょ」は「きゃ」のように組み合わせて使ってください。"
        : "対応するひらがな・カタカナ、句読点（！？。、）、長音（ー）、空白を使ってください。";
    messages.push(`${locations}は使えません。${hint}`);
  }
  if (submitted && length === 0) messages.push("変換する文字を入力してください。");

  return { value, length, message: messages.join(" "), invalidRanges: mergedRanges };
}

// エラーを表示し、入力欄にフォーカスを戻す。
function showInputError(result) {
  setInputError(result.message, true, result.invalidRanges);
  input.focus();
}

// バイト列からQRコードのPNG画像（データURL）を作る。
function makeQrPng(bytes) {
  const { QrCode, QrSegment } = qrcodegen;
  // ECI 26 はUTF-8を表す。日本語が文字化けせずに読めるように指定する。
  const segments = [QrSegment.makeEci(26), QrSegment.makeBytes(Array.from(bytes))];
  // 誤り訂正レベルM、型番1〜40の範囲で、入る最小サイズを自動選択する。
  const qr = QrCode.encodeSegments(segments, QrCode.Ecc.MEDIUM, 1, 40, -1, false);
  // 余白を含めた一辺のモジュール数。
  const modules = qr.size + QUIET_ZONE * 2;
  // 全体が512px以上になるように、1モジュールあたりのピクセル数を決める。
  const scale = Math.ceil(512 / modules);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = modules * scale;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Canvas 2D context is unavailable.");
  }

  // 背景を白で塗る。
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  // 黒モジュールを描く。余白の分だけ位置をずらす。
  context.fillStyle = "#000";
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.getModule(x, y)) {
        context.fillRect((x + QUIET_ZONE) * scale, (y + QUIET_ZONE) * scale, scale, scale);
      }
    }
  }

  // PNGのデータURLに変換する。失敗した場合は例外にして呼び出し側で表示する。
  const png = canvas.toDataURL("image/png");
  if (!png.startsWith("data:image/png;base64,")) {
    throw new Error("Canvas PNG export failed.");
  }
  return png;
}

// 現在の入力内容で検証し、画面表示を更新する。
function updateInput() {
  if (!kanaKeys || isComposing) {
    generateButton.disabled = true;
    return;
  }
  const result = validateInput(input.value);
  setInputError(result.message, Boolean(result.message) || result.length === 0, result.invalidRanges);
}

// IMEの変換開始時に、確定済みの入力に対するエラー表示を消す。
function beginComposition() {
  isComposing = true;
  if (kanaKeys) {
    setInputError("", true);
  }
}

input.addEventListener("compositionstart", beginComposition);
input.addEventListener("input", (event) => {
  if (event.isComposing && !isComposing) beginComposition();
  updateInput();
});
// IMEの変換が確定したタイミングで検証する。
input.addEventListener("compositionend", () => {
  isComposing = false;
  updateInput();
});
// テキストエリアのスクロールに合わせて、波線レイヤーの位置も同期する。
input.addEventListener("scroll", () => {
  if (markers) {
    markers.scrollTop = input.scrollTop;
    markers.scrollLeft = input.scrollLeft;
  }
}, { passive: true });
// 同じタブで「使い方」を開く前に、入力を一時保存する。
document.querySelector(".howto-link")?.addEventListener("click", (event) => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  try {
    sessionStorage.setItem(GUIDE_DRAFT_KEY, input.value);
  } catch {
    // ストレージを使えない環境でも、リンクによる移動は続ける。
  }
});

// ブラウザーが入力を復元済みなら、その値を優先する。
window.addEventListener("pageshow", () => {
  try {
    const draft = sessionStorage.getItem(GUIDE_DRAFT_KEY);
    if (draft !== null) {
      if (!input.value) input.value = draft;
      sessionStorage.removeItem(GUIDE_DRAFT_KEY);
    }
  } catch {
    // ストレージを使えない場合も、現在の入力を検証する。
  }
  updateInput();
});
updateInput();

// 対応文字データベース（kana-db.json）を読み込む。
// single（1文字）と combo（組み合わせ）をまとめて、照合用の Set にする。
fetch("kana-db.json")
  .then((response) => {
    if (!response.ok) {
      throw new Error(`kana-db.json: HTTP ${response.status}`);
    }
    return response.json();
  })
  .then((data) => {
    const single = Array.isArray(data.single) ? data.single : [];
    const combo = Array.isArray(data.combo) ? data.combo : [];
    kanaKeys = new Set([...single, ...combo]);
    maxKeyLength = 0;
    for (const key of kanaKeys) {
      const keyLength = Array.from(segmenter.segment(key)).length;
      if (keyLength > maxKeyLength) {
        maxKeyLength = keyLength;
      }
    }
    updateInput();
  })
  .catch((cause) => {
    console.error("対応文字データの読み込みに失敗しました。", cause);
    setInputError("対応文字データを読み込めませんでした。ページを再読み込みしてください。", true);
  });

// 「QRコードを生成」が押されたときの処理。
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (isComposing) return;

  // データベースの読み込みが終わっていない場合は生成しない。
  if (!kanaKeys) {
    setInputError("対応文字データを読み込んでいます。少しお待ちください。", true);
    return;
  }

  // 入力表示は保ち、カタカナをひらがなに変換した文字列をQRコードに入れる。
  const source = input.value;
  const result = validateInput(source, true);
  if (result.message) {
    showInputError(result);
    return;
  }

  // UTF-8のバイト数がQRコードの容量を超えないか確認する。
  const bytes = encoder.encode(result.value);
  if (bytes.length > MAX_UTF8_BYTES) {
    showInputError({ message: "文字の組み合わせが長すぎます。短くして再度お試しください。" });
    return;
  }

  // エラー表示を消してからQRコードを生成し、ダイアログで表示する。
  setInputError("");
  try {
    image.src = makeQrPng(bytes);
    // QRコードはひらがなに変換し、画面の文字表示は入力どおりにする。
    if (caption) {
      caption.textContent = source;
    }
    dialog.showModal();
  } catch (cause) {
    console.error("QR code generation failed.", cause);
    setInputError("QRコードの生成に失敗しました。ページを再読み込みしてお試しください。", false);
  }
});

// 「閉じる」ボタンで結果ダイアログを閉じる。
close.addEventListener("click", () => dialog.close());
