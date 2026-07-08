const imageInput = document.getElementById("imageInput");
const imageInputName = document.getElementById("imageInputName");
const lineYInput = document.getElementById("lineY");
const lineYValue = document.getElementById("lineYValue");
const lineAngleInput = document.getElementById("lineAngle");
const lineAngleValue = document.getElementById("lineAngleValue");
const bandHeightInput = document.getElementById("bandHeight");
const bandHeightValue = document.getElementById("bandHeightValue");
const stretchAmountInput = document.getElementById("stretchAmount");
const stretchAmountValue = document.getElementById("stretchAmountValue");
const zoomAmountInput = document.getElementById("zoomAmount");
const zoomAmountValue = document.getElementById("zoomAmountValue");
const randomParamsBtn = document.getElementById("randomParamsBtn");
const animateTendBtn = document.getElementById("animateTendBtn");
const exportVideoBtn = document.getElementById("exportVideoBtn");
const downloadBtn = document.getElementById("downloadBtn");
const resetEditBtn = document.getElementById("resetEditBtn");
const zeroParamsBtn = document.getElementById("zeroParamsBtn");
const canvas = document.getElementById("previewCanvas");
const lineMarker = document.getElementById("lineMarker");
const statusEl = document.getElementById("status");

const ctx = canvas.getContext("2d");

let originalPreviewImageData = null;
let currentPreviewImageData = null;
let sourceImageEl = null;
let sourceRasterCanvas = null;
let sourceFile = null;
let sourceWidth = 0;
let sourceHeight = 0;
let operationHistory = [];
let uploadedObjectUrl = null;

const DEFAULT_STRETCH_AMOUNT = 160;
const DEFAULT_LINE_ANGLE = 0;
const DEFAULT_BAND_HEIGHT = 1;
const DEFAULT_ZOOM_AMOUNT = 100;
const DEFAULT_SAMPLE_IMAGE = "素材15.png";
const EXPORT_VIDEO_WIDTH = 1080;
const EXPORT_VIDEO_HEIGHT = 1920;
const EXPORT_VIDEO_FPS = 30;
const EXPORT_VIDEO_SECONDS = 8;
const PREVIEW_ANIM_BASE_MS = 1200;
const PREVIEW_ANIM_PER_STRETCH_MS = 3;
const PREVIEW_MAX_SIDE = 1800;
const MAX_EXPORT_WORKING_BYTES = 850 * 1024 * 1024;
const MAX_EXPORT_TOTAL_PIXELS = 180_000_000;
const EXPORT_YIELD_EVERY_COLUMNS = 256;
const VIDEO_MIME_TYPES = ["video/mp4;codecs=avc1.42E01E", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];

let controlsBaseEnabled = false;
let controlsBusy = false;

function setStatus(text) {
  statusEl.textContent = text;
}

function setImageInputName(name) {
  imageInputName.textContent = name;
}

function nextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

function toMB(bytes) {
  return Math.round(bytes / (1024 * 1024));
}

function waitMs(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function easeInOutCubic(t) {
  if (t < 0.5) {
    return 4 * t * t * t;
  }

  return 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeInOutSmoother(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutViscous(t) {
  // Sine ease-in-out: slow start/end with a lively middle speed.
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function getMeltFrameState(t, baseY, baseAngle, stretchAmount, maxY) {
  const stretchScale = easeInOutViscous(clamp(t, 0, 1));
  const y = clamp(Math.round(baseY), 0, maxY);
  const angle = baseAngle;

  return {
    y,
    angle,
    stretch: Math.round(stretchAmount * stretchScale),
  };
}

function getSelectedVideoResolution() {
  return { width: EXPORT_VIDEO_WIDTH, height: EXPORT_VIDEO_HEIGHT };
}

function drawCanvasFillWidthCroppedVertically(sourceCanvas, targetCanvas, targetCtx) {
  const scale = targetCanvas.width / sourceCanvas.width;
  const drawW = targetCanvas.width;
  const drawH = Math.round(sourceCanvas.height * scale);
  const offsetY = Math.floor((targetCanvas.height - drawH) / 2);

  targetCtx.fillStyle = "#fff";
  targetCtx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
  targetCtx.drawImage(sourceCanvas, 0, 0, sourceCanvas.width, sourceCanvas.height, 0, offsetY, drawW, drawH);
}

function drawCanvasFillWidthFixedAnchor(sourceCanvas, targetCanvas, targetCtx, fixedOffsetY, zoomScale = 1) {
  const scale = (targetCanvas.width * zoomScale) / sourceCanvas.width;
  const drawW = Math.round(targetCanvas.width * zoomScale);
  const drawH = Math.round(sourceCanvas.height * scale);
  const offsetX = Math.floor((targetCanvas.width - drawW) / 2);

  targetCtx.fillStyle = "#fff";
  targetCtx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
  targetCtx.drawImage(sourceCanvas, 0, 0, sourceCanvas.width, sourceCanvas.height, offsetX, fixedOffsetY, drawW, drawH);
}

function chooseVideoMimeType() {
  if (typeof MediaRecorder === "undefined") {
    return null;
  }

  for (const type of VIDEO_MIME_TYPES) {
    if (typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }

  return "";
}

function estimateFramesForOperation(stretchAmount, angleDeg, bandHeight) {
  const stretchFrames = Math.max(4, Math.round(Math.abs(stretchAmount) / 35));
  const angleBoost = Math.round(Math.abs(angleDeg) / 24);
  const bandBoost = Math.round(Math.max(0, bandHeight - 1) / 18);
  return Math.max(4, Math.min(12, stretchFrames + angleBoost + bandBoost));
}

function estimateTimelineFrames(ops) {
  return ops.reduce((sum, op) => sum + estimateFramesForOperation(op.stretchAmount, op.angleDeg, op.bandHeight), 0);
}

function buildTimelineFramePlan(ops, totalFrames) {
  if (ops.length === 0) {
    return [];
  }

  const weights = ops.map((op) => Math.max(1, estimateFramesForOperation(op.stretchAmount, op.angleDeg, op.bandHeight)));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const raw = weights.map((w) => (w / totalWeight) * totalFrames);
  const frames = raw.map((v) => Math.max(1, Math.floor(v)));

  let used = frames.reduce((sum, v) => sum + v, 0);
  const order = raw
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac);

  let cursor = 0;
  while (used < totalFrames) {
    frames[order[cursor % order.length].index] += 1;
    used += 1;
    cursor += 1;
  }

  while (used > totalFrames) {
    const target = frames.findIndex((v) => v > 1);
    if (target === -1) {
      break;
    }
    frames[target] -= 1;
    used -= 1;
  }

  return frames;
}

async function waitForFrameDeadline(startTime, frameIndex, fps) {
  const targetTime = startTime + ((frameIndex + 1) * 1000) / fps;
  while (performance.now() < targetTime) {
    await nextFrame();
  }
}

function buildPaddedBaseImageData(imageData, ops) {
  const totalStretch = ops.reduce((sum, op) => sum + Math.max(0, Math.floor(op.stretchAmount)), 0);
  const padYRaw = Math.max(120, Math.round(imageData.height * 0.5 + totalStretch * 0.25));
  const padY = Math.min(1600, padYRaw);

  const paddedCanvas = document.createElement("canvas");
  paddedCanvas.width = imageData.width;
  paddedCanvas.height = imageData.height + padY * 2;
  const paddedCtx = paddedCanvas.getContext("2d", { willReadFrequently: true });

  paddedCtx.fillStyle = "#fff";
  paddedCtx.fillRect(0, 0, paddedCanvas.width, paddedCanvas.height);

  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = imageData.width;
  srcCanvas.height = imageData.height;
  srcCanvas.getContext("2d").putImageData(imageData, 0, 0);
  paddedCtx.drawImage(srcCanvas, 0, padY);

  return {
    imageData: paddedCtx.getImageData(0, 0, paddedCanvas.width, paddedCanvas.height),
    padY,
  };
}

function estimateExportPlan() {
  let fullHeight = sourceHeight;
  let peakBytes = sourceWidth * sourceHeight * 4;

  for (const op of operationHistory) {
    const scale = fullHeight / op.previewHeightBefore;
    const scaledStretch = Math.max(0, Math.round(op.stretchAmount * scale));
    const nextHeight = fullHeight + scaledStretch;
    const stepBytes = sourceWidth * (fullHeight + nextHeight) * 4;
    if (stepBytes > peakBytes) {
      peakBytes = stepBytes;
    }
    fullHeight = nextHeight;
  }

  return {
    finalWidth: sourceWidth,
    finalHeight: fullHeight,
    peakBytes,
    finalPixels: sourceWidth * fullHeight,
  };
}

function validateExportPlan(plan) {
  if (plan.finalPixels > MAX_EXPORT_TOTAL_PIXELS) {
    throw new Error("EXPORT_PIXELS_LIMIT");
  }

  if (plan.peakBytes > MAX_EXPORT_WORKING_BYTES) {
    throw new Error("EXPORT_MEMORY_LIMIT");
  }
}

function drawImageData(imageData) {
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  ctx.putImageData(imageData, 0, 0);
  updateLineMarkerVisual();
}

function cloneImageData(imageData) {
  return new ImageData(new Uint8ClampedArray(imageData.data), imageData.width, imageData.height);
}

function updateLineMarkerVisual() {
  if (!currentPreviewImageData) {
    lineMarker.style.opacity = "0";
    return;
  }

  const y = Number(lineYInput.value);
  const angle = Number(lineAngleInput.value);
  const markerY = (y / currentPreviewImageData.height) * canvas.clientHeight;
  const markerLength = Math.hypot(canvas.clientWidth, canvas.clientHeight) * 1.2;

  lineMarker.style.width = `${markerLength}px`;
  lineMarker.style.left = "50%";
  lineMarker.style.top = `${Math.max(0, markerY)}px`;
  lineMarker.style.transform = `translate(-50%, -50%) rotate(${angle}deg)`;
  lineMarker.style.opacity = "1";
}

function getPreviewSize(width, height) {
  const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function refreshControlAvailability() {
  const enabled = controlsBaseEnabled && !controlsBusy;
  const disabled = !enabled;

  randomParamsBtn.disabled = disabled;
  animateTendBtn.disabled = disabled;
  exportVideoBtn.disabled = disabled;
  downloadBtn.disabled = disabled;
  resetEditBtn.disabled = disabled;
  zeroParamsBtn.disabled = disabled;
  lineYInput.disabled = disabled;
  lineAngleInput.disabled = disabled;
  bandHeightInput.disabled = disabled;
  stretchAmountInput.disabled = disabled;
  zoomAmountInput.disabled = disabled;
  imageInput.disabled = controlsBusy;
}

function setControlsBusy(busy) {
  controlsBusy = busy;
  refreshControlAvailability();
}

function setControlsEnabled(enabled) {
  controlsBaseEnabled = enabled;
  refreshControlAvailability();
}

function updateStatusDimensions(extra = "") {
  if (!currentPreviewImageData || !(sourceImageEl || sourceFile || sourceRasterCanvas)) {
    return;
  }

  const base = `preview ${currentPreviewImageData.width} x ${currentPreviewImageData.height} / export ${sourceWidth} x ${sourceHeight}`;
  setStatus(extra ? `${base} ${extra}` : base);
}

function finalizePreviewBinding(previewCanvas, fullWidth, fullHeight) {
  sourceWidth = fullWidth;
  sourceHeight = fullHeight;

  originalPreviewImageData = previewCanvas
    .getContext("2d", { willReadFrequently: true })
    .getImageData(0, 0, previewCanvas.width, previewCanvas.height);
  currentPreviewImageData = cloneImageData(originalPreviewImageData);
  operationHistory = [];

  lineYInput.min = "0";
  lineYInput.max = String(previewCanvas.height - 1);
  lineYInput.value = String(Math.floor(previewCanvas.height / 2));
  lineYValue.textContent = `${lineYInput.value} px`;
  lineAngleInput.value = String(DEFAULT_LINE_ANGLE);
  bandHeightInput.value = String(DEFAULT_BAND_HEIGHT);
  stretchAmountInput.value = String(DEFAULT_STRETCH_AMOUNT);
  zoomAmountInput.value = String(DEFAULT_ZOOM_AMOUNT);
  lineAngleValue.textContent = `${lineAngleInput.value} deg`;
  bandHeightValue.textContent = `${bandHeightInput.value} px`;
  stretchAmountValue.textContent = `${stretchAmountInput.value} px`;
  zoomAmountValue.textContent = `${zoomAmountInput.value} %`;

  setControlsEnabled(true);
  drawImageData(currentPreviewImageData);
  updateStatusDimensions();
}

function bindImageToCanvas(img) {
  sourceImageEl = img;
  sourceRasterCanvas = null;
  sourceFile = null;
  const fullWidth = img.naturalWidth;
  const fullHeight = img.naturalHeight;

  const pSize = getPreviewSize(fullWidth, fullHeight);
  const previewWidth = pSize.width;
  const previewHeight = pSize.height;

  const workCanvas = document.createElement("canvas");
  workCanvas.width = previewWidth;
  workCanvas.height = previewHeight;
  const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });
  workCtx.drawImage(img, 0, 0, previewWidth, previewHeight);

  finalizePreviewBinding(workCanvas, fullWidth, fullHeight);
}

function isTiffFile(file) {
  return file.type === "image/tiff" || /\.tiff?$/i.test(file.name);
}

async function loadTiffFile(file) {
  if (typeof UTIF === "undefined") {
    throw new Error("TIFF_DECODER_UNAVAILABLE");
  }

  const buffer = await file.arrayBuffer();
  const ifds = UTIF.decode(buffer);
  if (!ifds || ifds.length === 0) {
    throw new Error("TIFF_IFD_NOT_FOUND");
  }

  const ifd = ifds[0];
  UTIF.decodeImage(buffer, ifd);
  const rgba = UTIF.toRGBA8(ifd);

  const fullWidth = ifd.width;
  const fullHeight = ifd.height;
  if (!fullWidth || !fullHeight) {
    throw new Error("TIFF_DIMENSION_INVALID");
  }

  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = fullWidth;
  fullCanvas.height = fullHeight;
  const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: true });
  const imageData = new ImageData(new Uint8ClampedArray(rgba), fullWidth, fullHeight);
  fullCtx.putImageData(imageData, 0, 0);

  sourceImageEl = null;
  sourceRasterCanvas = fullCanvas;
  sourceFile = file;

  const pSize = getPreviewSize(fullWidth, fullHeight);
  const previewCanvas = document.createElement("canvas");
  previewCanvas.width = pSize.width;
  previewCanvas.height = pSize.height;
  const previewCtx = previewCanvas.getContext("2d", { willReadFrequently: true });
  previewCtx.drawImage(fullCanvas, 0, 0, pSize.width, pSize.height);

  finalizePreviewBinding(previewCanvas, fullWidth, fullHeight);
}

function bindBitmapPreview(bitmap, fullWidth, fullHeight, file) {
  sourceImageEl = null;
  sourceFile = file;

  const workCanvas = document.createElement("canvas");
  workCanvas.width = bitmap.width;
  workCanvas.height = bitmap.height;
  const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });
  workCtx.drawImage(bitmap, 0, 0);

  if (typeof bitmap.close === "function") {
    bitmap.close();
  }

  finalizePreviewBinding(workCanvas, fullWidth, fullHeight);
}

async function readImageDimensions(file) {
  const header = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());

  if (
    header.length >= 24 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47
  ) {
    const width = (header[16] << 24) | (header[17] << 16) | (header[18] << 8) | header[19];
    const height = (header[20] << 24) | (header[21] << 16) | (header[22] << 8) | header[23];
    if (width > 0 && height > 0) {
      return { width, height };
    }
  }

  if (header.length > 4 && header[0] === 0xff && header[1] === 0xd8) {
    let i = 2;

    while (i + 9 < header.length) {
      if (header[i] !== 0xff) {
        i += 1;
        continue;
      }

      const marker = header[i + 1];
      i += 2;

      if (marker === 0xd8 || marker === 0xd9) {
        continue;
      }

      if (i + 1 >= header.length) {
        break;
      }

      const segmentLength = (header[i] << 8) | header[i + 1];
      if (segmentLength < 2 || i + segmentLength > header.length) {
        break;
      }

      const isSOF =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);

      if (isSOF && i + 7 < header.length) {
        const height = (header[i + 3] << 8) | header[i + 4];
        const width = (header[i + 5] << 8) | header[i + 6];
        if (width > 0 && height > 0) {
          return { width, height };
        }
      }

      i += segmentLength;
    }
  }

  return null;
}

async function tryLoadLargePreview(file) {
  const dimensions = await readImageDimensions(file);
  if (!dimensions || typeof createImageBitmap !== "function") {
    return false;
  }

  const pSize = getPreviewSize(dimensions.width, dimensions.height);
  const bitmap = await createImageBitmap(file, {
    resizeWidth: pSize.width,
    resizeHeight: pSize.height,
    resizeQuality: "high",
  });

  bindBitmapPreview(bitmap, dimensions.width, dimensions.height, file);
  updateStatusDimensions("(large preview mode)");
  return true;
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image load failed"));
    img.src = src;
  });
}

async function loadDefaultSampleImage() {
  setStatus("サンプル画像を読み込み中...");

  try {
    const img = await loadImageElement(DEFAULT_SAMPLE_IMAGE);
    bindImageToCanvas(img);
    setImageInputName(DEFAULT_SAMPLE_IMAGE);
    updateStatusDimensions(`(sample: ${DEFAULT_SAMPLE_IMAGE})`);
  } catch (_error) {
    setImageInputName("ファイル未選択");
    setStatus("画像を読み込んでください。");
  }
}

function tendImage(sourceImageData, lineY, angleDeg, bandHeight, stretchAmount) {
  const srcW = sourceImageData.width;
  const srcH = sourceImageData.height;
  const src = sourceImageData.data;

  const stretch = Math.max(0, Math.floor(stretchAmount));
  const thickness = Math.max(1, Math.min(srcH, Math.floor(bandHeight)));
  const slope = Math.tan((angleDeg * Math.PI) / 180);
  const outH = srcH + stretch;

  const out = new ImageData(srcW, outH);
  const outData = out.data;

  const centerX = (srcW - 1) / 2;
  const halfThickness = (thickness - 1) / 2;

  for (let x = 0; x < srcW; x += 1) {
    const yAtX = lineY + slope * (x - centerX);
    const bandStart = Math.max(0, Math.min(srcH - thickness, Math.round(yAtX - halfThickness)));

    for (let y = 0; y < bandStart; y += 1) {
      const srcIdx = (y * srcW + x) * 4;
      const outIdx = (y * srcW + x) * 4;
      outData[outIdx] = src[srcIdx];
      outData[outIdx + 1] = src[srcIdx + 1];
      outData[outIdx + 2] = src[srcIdx + 2];
      outData[outIdx + 3] = src[srcIdx + 3];
    }

    for (let i = 0; i < stretch; i += 1) {
      const srcY = bandStart + (i % thickness);
      const dstY = bandStart + i;
      const srcIdx = (srcY * srcW + x) * 4;
      const outIdx = (dstY * srcW + x) * 4;
      outData[outIdx] = src[srcIdx];
      outData[outIdx + 1] = src[srcIdx + 1];
      outData[outIdx + 2] = src[srcIdx + 2];
      outData[outIdx + 3] = src[srcIdx + 3];
    }

    for (let y = bandStart; y < srcH; y += 1) {
      const srcIdx = (y * srcW + x) * 4;
      const dstY = y + stretch;
      const outIdx = (dstY * srcW + x) * 4;
      outData[outIdx] = src[srcIdx];
      outData[outIdx + 1] = src[srcIdx + 1];
      outData[outIdx + 2] = src[srcIdx + 2];
      outData[outIdx + 3] = src[srcIdx + 3];
    }
  }

  return out;
}

function applyTend() {
  if (!currentPreviewImageData) {
    return;
  }

  const y = Number(lineYInput.value);
  const angle = Number(lineAngleInput.value);
  const bandHeight = Number(bandHeightInput.value);
  const amount = Number(stretchAmountInput.value);
  const prevHeight = currentPreviewImageData.height;

  currentPreviewImageData = tendImage(currentPreviewImageData, y, angle, bandHeight, amount);
  drawImageData(currentPreviewImageData);

  lineYInput.max = String(currentPreviewImageData.height - 1);
  lineYInput.value = String(Math.min(y, currentPreviewImageData.height - 1));
  lineYValue.textContent = `${lineYInput.value} px`;

  operationHistory.push({
    lineY: y,
    angleDeg: angle,
    bandHeight,
    stretchAmount: amount,
    previewHeightBefore: prevHeight,
  });

  updateStatusDimensions(`(ops: ${operationHistory.length})`);
}

async function animateTend() {
  if (!currentPreviewImageData) {
    return;
  }

  const sourceFrame = cloneImageData(currentPreviewImageData);
  const y = Number(lineYInput.value);
  const angle = Number(lineAngleInput.value);
  const bandHeight = Number(bandHeightInput.value);
  const amount = Number(stretchAmountInput.value);
  const fps = EXPORT_VIDEO_FPS;
  const durationMs = PREVIEW_ANIM_BASE_MS + Math.min(1800, Math.abs(amount) * PREVIEW_ANIM_PER_STRETCH_MS);
  const frameCount = Math.max(24, Math.round((durationMs / 1000) * fps));
  const frameInterval = durationMs / frameCount;
  const prevHeight = currentPreviewImageData.height;

  if (amount <= 0) {
    setStatus("アニメ化するには伸ばす長さを1px以上にしてください。");
    return;
  }

  setControlsBusy(true);

  try {
    await new Promise((resolve) => {
      const start = performance.now();
      let frameIndex = 0;

      const tick = (now) => {
        const expectedIndex = Math.min(frameCount - 1, Math.floor((now - start) / frameInterval));

        while (frameIndex <= expectedIndex && frameIndex < frameCount) {
          const t = frameIndex / Math.max(1, frameCount - 1);
          const melt = getMeltFrameState(t, y, angle, amount, sourceFrame.height - 1);
          const frame = tendImage(sourceFrame, melt.y, melt.angle, bandHeight, melt.stretch);

          drawImageData(frame);
          setStatus(`Animate Tend... ${Math.round(t * 100)}%`);
          frameIndex += 1;
        }

        if (frameIndex < frameCount) {
          requestAnimationFrame(tick);
        } else {
          resolve();
        }
      };

      requestAnimationFrame(tick);
    });

    currentPreviewImageData = tendImage(sourceFrame, y, angle, bandHeight, amount);
    drawImageData(currentPreviewImageData);

    lineYInput.max = String(currentPreviewImageData.height - 1);
    lineYInput.value = String(Math.min(y, currentPreviewImageData.height - 1));
    lineYValue.textContent = `${lineYInput.value} px`;

    operationHistory.push({
      lineY: y,
      angleDeg: angle,
      bandHeight,
      stretchAmount: amount,
      previewHeightBefore: prevHeight,
    });

    updateStatusDimensions(`(animated ops: ${operationHistory.length})`);
  } finally {
    setControlsBusy(false);
  }
}

function zeroParams() {
  lineYInput.value = "0";
  lineYValue.textContent = "0 px";
  lineAngleInput.value = "0";
  lineAngleValue.textContent = "0 deg";
  stretchAmountInput.value = "0";
  stretchAmountValue.textContent = "0 px";
  bandHeightInput.value = "1";
  bandHeightValue.textContent = "1 px";
  updateLineMarkerVisual();
}

function resetEdits() {
  if (!originalPreviewImageData) {
    return;
  }

  currentPreviewImageData = cloneImageData(originalPreviewImageData);
  operationHistory = [];
  drawImageData(currentPreviewImageData);

  lineYInput.max = String(currentPreviewImageData.height - 1);
  lineYInput.value = String(Math.min(Number(lineYInput.value), currentPreviewImageData.height - 1));
  lineYValue.textContent = `${lineYInput.value} px`;

  updateStatusDimensions("(reset)");
}

function ensureExportBudget(srcW, srcH, stretch) {
  const nextH = srcH + stretch;
  const workingBytes = srcW * srcH * 4 + srcW * nextH * 4;

  if (workingBytes > MAX_EXPORT_WORKING_BYTES) {
    throw new Error("EXPORT_MEMORY_LIMIT");
  }
}

async function tendCanvas(sourceCanvas, lineY, angleDeg, bandHeight, stretchAmount, onProgress, shouldYield = true) {
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  const stretch = Math.max(0, Math.floor(stretchAmount));

  if (stretch === 0) {
    return sourceCanvas;
  }

  const thickness = Math.max(1, Math.min(srcH, Math.floor(bandHeight)));
  ensureExportBudget(srcW, srcH, stretch);

  const outCanvas = document.createElement("canvas");
  outCanvas.width = srcW;
  outCanvas.height = srcH + stretch;
  const outCtx = outCanvas.getContext("2d");

  const halfThickness = (thickness - 1) / 2;
  const absAngle = Math.abs(angleDeg);

  if (absAngle < 0.0001) {
    const bandStart = Math.max(0, Math.min(srcH - thickness, Math.round(lineY - halfThickness)));

    if (bandStart > 0) {
      outCtx.drawImage(sourceCanvas, 0, 0, srcW, bandStart, 0, 0, srcW, bandStart);
    }

    let written = 0;
    while (written < stretch) {
      const chunk = Math.min(thickness, stretch - written);
      outCtx.drawImage(sourceCanvas, 0, bandStart, srcW, chunk, 0, bandStart + written, srcW, chunk);
      written += chunk;
    }

    outCtx.drawImage(
      sourceCanvas,
      0,
      bandStart,
      srcW,
      srcH - bandStart,
      0,
      bandStart + stretch,
      srcW,
      srcH - bandStart,
    );

    return outCanvas;
  }

  const slope = Math.tan((angleDeg * Math.PI) / 180);
  const centerX = (srcW - 1) / 2;

  for (let x = 0; x < srcW; x += 1) {
    const yAtX = lineY + slope * (x - centerX);
    const bandStart = Math.max(0, Math.min(srcH - thickness, Math.round(yAtX - halfThickness)));

    if (bandStart > 0) {
      outCtx.drawImage(sourceCanvas, x, 0, 1, bandStart, x, 0, 1, bandStart);
    }

    let written = 0;
    while (written < stretch) {
      const chunk = Math.min(thickness, stretch - written);
      outCtx.drawImage(sourceCanvas, x, bandStart, 1, chunk, x, bandStart + written, 1, chunk);
      written += chunk;
    }

    outCtx.drawImage(
      sourceCanvas,
      x,
      bandStart,
      1,
      srcH - bandStart,
      x,
      bandStart + stretch,
      1,
      srcH - bandStart,
    );

    if (shouldYield && x % EXPORT_YIELD_EVERY_COLUMNS === 0) {
      if (typeof onProgress === "function") {
        onProgress(x / srcW);
      }
      await nextFrame();
    }
  }

  if (typeof onProgress === "function") {
    onProgress(1);
  }

  return outCanvas;
}

async function exportFullResolutionImage() {
  if (!(sourceImageEl || sourceFile || sourceRasterCanvas)) {
    return;
  }

  downloadBtn.disabled = true;
  setStatus("高解像度を書き出し中...");

  try {
    const exportPlan = estimateExportPlan();
    validateExportPlan(exportPlan);

    setStatus(
      `高解像度を書き出し準備 ${exportPlan.finalWidth} x ${exportPlan.finalHeight} / peak~${toMB(exportPlan.peakBytes)}MB`,
    );
    await nextFrame();

    let workCanvas = document.createElement("canvas");
    let sourceForExport = sourceRasterCanvas || sourceImageEl;

    if (!sourceForExport && sourceFile) {
      sourceForExport = await createImageBitmap(sourceFile);
    }

    if (!sourceForExport) {
      throw new Error("SOURCE_UNAVAILABLE");
    }

    workCanvas.width = sourceWidth;
    workCanvas.height = sourceHeight;
    const workCtx = workCanvas.getContext("2d");
    workCtx.drawImage(sourceForExport, 0, 0, sourceWidth, sourceHeight);

    if (sourceForExport instanceof ImageBitmap) {
      sourceForExport.close();
    }

    let fullHeightBefore = sourceHeight;
    const totalOps = operationHistory.length;

    for (let i = 0; i < operationHistory.length; i += 1) {
      const op = operationHistory[i];
      const scale = fullHeightBefore / op.previewHeightBefore;
      const scaledY = Math.round(op.lineY * scale);
      const scaledBand = Math.max(1, Math.round(op.bandHeight * scale));
      const scaledStretch = Math.max(0, Math.round(op.stretchAmount * scale));

      const previousCanvas = workCanvas;
      workCanvas = await tendCanvas(workCanvas, scaledY, op.angleDeg, scaledBand, scaledStretch, (ratio) => {
        setStatus(`高解像度書き出し中... ${i + 1}/${totalOps} (${Math.round(ratio * 100)}%)`);
      });
      fullHeightBefore = workCanvas.height;

      if (previousCanvas !== workCanvas) {
        previousCanvas.width = 1;
        previousCanvas.height = 1;
      }

      await nextFrame();
    }

    const blob = await new Promise((resolve) => {
      workCanvas.toBlob((result) => resolve(result), "image/png");
    });

    if (!blob) {
      throw new Error("BLOB_CREATION_FAILED");
    }

    const exportUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = exportUrl;
    link.download = "pixel-tended-print.png";
    link.click();
    URL.revokeObjectURL(exportUrl);

    setStatus(`書き出し完了 ${workCanvas.width} x ${workCanvas.height}`);
  } catch (error) {
    if (error instanceof Error && error.message === "EXPORT_MEMORY_LIMIT") {
      setStatus("書き出し前チェックで停止: メモリ不足見込みです。伸長量/操作回数を減らすと実行できます。");
    } else if (error instanceof Error && error.message === "EXPORT_PIXELS_LIMIT") {
      setStatus("書き出し前チェックで停止: 画像総ピクセルが大きすぎます。高さ増加を抑えてください。");
    } else {
      setStatus("書き出しに失敗しました。画像サイズかブラウザのメモリ制限をご確認ください。");
    }
  } finally {
    downloadBtn.disabled = false;
  }
}

async function exportAnimatedWebM() {
  if (!(sourceImageEl || sourceFile || sourceRasterCanvas)) {
    return;
  }

  if (typeof MediaRecorder === "undefined") {
    setStatus("このブラウザでは動画書き出しに対応していません。");
    return;
  }

  if (operationHistory.length === 0) {
    setStatus("履歴がありません。Tendを複数回実行してからタイムライン書き出ししてください。");
    return;
  }

  const fps = EXPORT_VIDEO_FPS;
  const { width: outW, height: outH } = getSelectedVideoResolution();
  const zoomScale = Number(zoomAmountInput.value) / 100;
  const totalFrames = Math.max(30, Math.round(EXPORT_VIDEO_SECONDS * fps));
  const framePlan = buildTimelineFramePlan(operationHistory, totalFrames);

  const recordCanvas = document.createElement("canvas");
  recordCanvas.width = outW;
  recordCanvas.height = outH;
  const recordCtx = recordCanvas.getContext("2d");

  const stream = recordCanvas.captureStream(fps);
  const mimeType = chooseVideoMimeType();
  const recorderOptions = mimeType ? { mimeType } : undefined;
  const recorder = new MediaRecorder(stream, recorderOptions);
  const chunks = [];

  recorder.addEventListener("dataavailable", (event) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  });

  const stopPromise = new Promise((resolve, reject) => {
    recorder.addEventListener("stop", resolve, { once: true });
    recorder.addEventListener(
      "error",
      (event) => {
        reject(event.error || new Error("VIDEO_RECORDER_ERROR"));
      },
      { once: true },
    );
  });

  setControlsBusy(true);
  setStatus(`履歴タイムラインを書き出し中... 0% (${outW}x${outH} ${fps}fps / ~${EXPORT_VIDEO_SECONDS}s)`);

  try {
    if (!originalPreviewImageData) {
      throw new Error("SOURCE_UNAVAILABLE");
    }

    const paddedBase = buildPaddedBaseImageData(originalPreviewImageData, operationHistory);
    let baseImageData2 = paddedBase.imageData;
    const initialBaseHeight = baseImageData2.height;

    const fixedScale = (outW * zoomScale) / baseImageData2.width;
    const fixedOffsetY = Math.floor(outH / 2 - (paddedBase.padY + originalPreviewImageData.height / 2) * fixedScale);

    const frameCanvas = document.createElement("canvas");
    const frameCtx = frameCanvas.getContext("2d");

    recorder.start();
    const startedAt = performance.now();

    let doneFrames = 0;

    for (let opIndex = 0; opIndex < operationHistory.length; opIndex += 1) {
      const op = operationHistory[opIndex];
      const opFrames = framePlan[opIndex] || 1;
      const tendY = op.lineY + paddedBase.padY;

      for (let i = 0; i < opFrames; i += 1) {
        const t = i / Math.max(1, opFrames - 1);
        const melt = getMeltFrameState(t, tendY, op.angleDeg, op.stretchAmount, baseImageData2.height - 1);

        const frameImageData = tendImage(baseImageData2, melt.y, melt.angle, op.bandHeight, melt.stretch);
        if (frameCanvas.width !== frameImageData.width || frameCanvas.height !== frameImageData.height) {
          frameCanvas.width = frameImageData.width;
          frameCanvas.height = frameImageData.height;
        }
        frameCtx.putImageData(frameImageData, 0, 0);
        const grownHeightPx = Math.max(0, frameImageData.height - initialBaseHeight) * fixedScale;
        const dynamicOffsetY = fixedOffsetY - Math.round(grownHeightPx * 0.18);
        drawCanvasFillWidthFixedAnchor(frameCanvas, recordCanvas, recordCtx, dynamicOffsetY, zoomScale);

        doneFrames += 1;
        setStatus(
          `履歴タイムラインを書き出し中... ${Math.round((doneFrames / totalFrames) * 100)}% (${opIndex + 1}/${operationHistory.length})`,
        );

        await nextFrame();
      }

      baseImageData2 = tendImage(baseImageData2, tendY, op.angleDeg, op.bandHeight, op.stretchAmount);
    }

    await nextFrame();
    recorder.stop();
    await stopPromise;

    if (chunks.length === 0) {
      throw new Error("VIDEO_BLOB_EMPTY");
    }

    const chosenType = mimeType || "video/webm";
    const isMp4 = chosenType.startsWith("video/mp4");
    const blob = new Blob(chunks, { type: chosenType });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = isMp4
      ? `pixel-timeline-${outW}x${outH}-${fps}fps.mp4`
      : `pixel-timeline-${outW}x${outH}-${fps}fps.webm`;
    link.click();
    URL.revokeObjectURL(url);

    if (isMp4) {
      setStatus(`MP4書き出し完了 ${outW} x ${outH} / ${fps}fps`);
    } else {
      setStatus("この環境は直接MP4録画に非対応のためWebMで保存しました。必要なら ffmpeg -i input.webm -c:v libx264 -pix_fmt yuv420p output.mp4 で変換できます。");
    }
  } catch (_error) {
    setStatus("動画書き出しに失敗しました。ブラウザを更新して再試行してください。");
  } finally {
    stream.getTracks().forEach((track) => {
      track.stop();
    });
    setControlsBusy(false);
  }
}

imageInput.addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }

  setImageInputName(file.name);

  setStatus("画像を読み込み中...");

  if (uploadedObjectUrl) {
    URL.revokeObjectURL(uploadedObjectUrl);
  }

  uploadedObjectUrl = URL.createObjectURL(file);

  (async () => {
    try {
      if (isTiffFile(file)) {
        setStatus("TIFFを読み込み中...");
        await loadTiffFile(file);
        updateStatusDimensions("(TIFF)");
        return;
      }

      if (file.size >= 200 * 1024 * 1024) {
        setStatus("大容量画像の低負荷プレビューを作成中...");
        const loaded = await tryLoadLargePreview(file);
        if (loaded) {
          return;
        }
      }

      const img = await loadImageElement(uploadedObjectUrl);
      bindImageToCanvas(img);
      sourceFile = file;
    } catch (_error) {
      setStatus("画像の読み込みに失敗しました。PNG/JPEG/TIFF形式か、さらに軽いプレビュー用画像でお試しください。");
    }
  })();
});

lineYInput.addEventListener("input", () => {
  lineYValue.textContent = `${lineYInput.value} px`;
  updateLineMarkerVisual();
});

lineAngleInput.addEventListener("input", () => {
  lineAngleValue.textContent = `${lineAngleInput.value} deg`;
  updateLineMarkerVisual();
});

bandHeightInput.addEventListener("input", () => {
  bandHeightValue.textContent = `${bandHeightInput.value} px`;
});

stretchAmountInput.addEventListener("input", () => {
  stretchAmountValue.textContent = `${stretchAmountInput.value} px`;
});

zoomAmountInput.addEventListener("input", () => {
  zoomAmountValue.textContent = `${zoomAmountInput.value} %`;
});

randomParamsBtn.addEventListener("click", () => {
  if (!currentPreviewImageData) {
    return;
  }

  const randomY = Math.floor(Math.random() * currentPreviewImageData.height);
  const randomAngle = Math.floor(Math.random() * 121) - 60;
  const randomBandHeight = Math.max(1, Math.floor(Math.random() * Math.min(20, currentPreviewImageData.height)) + 1);
  const randomStretch = Math.floor(Math.random() * 401);

  lineYInput.value = String(randomY);
  lineYValue.textContent = `${lineYInput.value} px`;
  lineAngleInput.value = String(randomAngle);
  lineAngleValue.textContent = `${lineAngleInput.value} deg`;
  bandHeightInput.value = String(randomBandHeight);
  bandHeightValue.textContent = `${bandHeightInput.value} px`;
  stretchAmountInput.value = String(randomStretch);
  stretchAmountValue.textContent = `${stretchAmountInput.value} px`;

  updateLineMarkerVisual();
});

animateTendBtn.addEventListener("click", () => {
  animateTend();
});

resetEditBtn.addEventListener("click", () => {
  resetEdits();
});

zeroParamsBtn.addEventListener("click", () => {
  zeroParams();
});

downloadBtn.addEventListener("click", () => {
  exportFullResolutionImage();
});

exportVideoBtn.addEventListener("click", () => {
  exportAnimatedWebM();
});

window.addEventListener("resize", updateLineMarkerVisual);

loadDefaultSampleImage();
