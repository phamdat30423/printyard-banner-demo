(() => {
  "use strict";

  // Leave blank for the browser demo or set a same-origin path such as "./api.php".
  const API_URL = "";
  const CONFIG_KEY = "printyard.config.v1";
  const HISTORY_KEY = "printyard.orders.v1";
  const CM_PER_UNIT = { cm: 1, m: 100, ft: 30.48, in: 2.54 };
  const FILE_FORMATS = ["pdf", "ai", "eps", "png", "jpg", "jpeg", "webp", "tiff", "tif"];
  const RASTER_FORMATS = ["png", "jpg", "jpeg", "webp"];
  const BYTES_PER_MB = 1024 * 1024;
  const DIMENSION_LABELS = { minWidthCm: "minimum width", maxWidthCm: "maximum width", minHeightCm: "minimum height", maxHeightCm: "maximum height" };
  const LIMIT_FIELDS = Object.keys(DIMENSION_LABELS);
  const PRICE_MODES = { flat: "Flat per banner", per_perimeter_meter: "Per perimeter metre" };
  const EFFECTS = { none: "No visual effect", hem: "Hemmed edges", pocket_both: "Top & bottom sleeves", pocket_top: "Top sleeve", eyelets: "Metal eyelets" };
  const DEFAULTS = {
    minWidthCm: 30, maxWidthCm: 600, minHeightCm: 30, maxHeightCm: 300,
    minOrderCharge: 15, currencySymbol: "$", maxFileSizeMb: 25,
    allowedFormats: FILE_FORMATS,
    materials: [
      { id: "frontlit", name: "440gsm Frontlit Vinyl", description: "Everyday indoor or outdoor use", gsm: 440, ratePerSqm: 18, active: true },
      { id: "blockout", name: "510gsm Heavy Blockout Vinyl", description: "Opaque stock for bright spaces", gsm: 510, ratePerSqm: 24, active: true },
      { id: "mesh", name: "Perforated Wind Mesh", description: "Lets wind through outdoors", gsm: 270, ratePerSqm: 22, active: true, maxWidthCm: 500 },
      { id: "fabric", name: "Premium Matte Fabric", description: "Low-glare finish for displays", gsm: 230, ratePerSqm: 28, active: true, maxHeightCm: 250 }
    ],
    finishings: [
      { id: "hem", name: "Hemmed Edges", pricing: "per_perimeter_meter", surcharge: 1.5, effect: "hem", active: true },
      { id: "pocket-both", name: "Pole Pockets (Top & Bottom)", pricing: "flat", surcharge: 12, effect: "pocket_both", active: true },
      { id: "pocket-top", name: "Pole Pockets (Top Only)", pricing: "flat", surcharge: 7, effect: "pocket_top", active: true },
      { id: "eyelets", name: "Metal Eyelets / Grommets", pricing: "flat", surcharge: 6, effect: "eyelets", active: true }
    ]
  };

  const $ = (id) => document.getElementById(id);
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const formatNumber = (value, min = 0, max = 2) =>
    new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max }).format(value);
  const money = (minor, currency) => currency + formatNumber(minor / 100, 2);
  const rate = (value, currency) => currency + formatNumber(value, Number.isInteger(value) ? 0 : 2);
  const roundedDimension = (value) => Number(value.toFixed(8));
  const toMinor = (value) => Math.round(Number((value * 100).toFixed(8)));
  const pocket = (effect) => effect === "pocket_top" || effect === "pocket_both";
  const fileExtension = (name) => name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const sizeInput = (input) => input.value === "" ? NaN : input.valueAsNumber;
  const describeArea = (area) => formatNumber(area, 2, 10) + " m²";
  const describeSize = (width, height) => formatNumber(width, 0, 8) + " × " + formatNumber(height, 0, 8) + " cm";

  class ApiError extends Error {
    constructor(message, status = 0) {
      super(message);
      this.status = status;
    }
  }

  function element(tag, className, label) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (label !== undefined) node.textContent = label;
    return node;
  }

  function message(target, content) {
    target.textContent = content;
    target.hidden = !content;
  }

  function decimal(value, label, minimum, maximum, precision = 8) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
      throw new Error(label + " must be between " + minimum + " and " + maximum + ".");
    }
    const normalized = Number(value.toFixed(precision));
    if (Math.abs(value - normalized) > 1e-10) throw new Error(label + " supports up to " + precision + " decimal places.");
    return normalized;
  }

  function cleanText(value, label, max, required = true) {
    if (typeof value !== "string" || /[\x00-\x1f\x7f]/.test(value) || Array.from(value.trim()).length > max || (required && !value.trim())) {
      throw new Error(label + " must contain " + (required ? "1 to " : "up to ") + max + " characters.");
    }
    return value.trim();
  }

  function readLimits(input, label, optional = false) {
    return Object.fromEntries(LIMIT_FIELDS.map((field) => {
      const value = input[field];
      return [field, optional && (value === null || value === undefined) ? null : decimal(value, label + " " + DIMENSION_LABELS[field], .01, 10000)];
    }));
  }

  function effectiveLimits(global, material = {}) {
    return {
      minWidthCm: Math.max(global.minWidthCm, material.minWidthCm ?? 0),
      maxWidthCm: Math.min(global.maxWidthCm, material.maxWidthCm ?? Infinity),
      minHeightCm: Math.max(global.minHeightCm, material.minHeightCm ?? 0),
      maxHeightCm: Math.min(global.maxHeightCm, material.maxHeightCm ?? Infinity)
    };
  }

  function hasOverlap(limits) {
    return limits.minWidthCm <= limits.maxWidthCm && limits.minHeightCm <= limits.maxHeightCm;
  }

  function readEntries(entries, type, validate) {
    if (!Array.isArray(entries) || entries.length > 100) throw new Error("Use a list of up to 100 " + type + ".");
    const ids = new Set();
    return entries.map((entry, index) => {
      if (!entry || typeof entry.id !== "string" || !/^[a-z0-9-]{1,48}$/.test(entry.id) || ids.has(entry.id) || typeof entry.active !== "boolean") {
        throw new Error("Each " + type + " entry needs a unique ID and an active setting.");
      }
      ids.add(entry.id);
      return { id: entry.id, active: entry.active, ...validate(entry, index) };
    });
  }

  function normalizeConfig(input) {
    if (!input || typeof input !== "object") throw new Error("The configuration must be a JSON object.");
    const limits = readLimits(input, "Global");
    if (!hasOverlap(limits)) throw new Error("Each global minimum must be at or below its maximum.");
    if (!Array.isArray(input.allowedFormats) || !input.allowedFormats.length || input.allowedFormats.length > 40) {
      throw new Error("Enter at least one allowed artwork extension.");
    }
    const allowedFormats = [...new Set(input.allowedFormats.map((value) => {
      const extension = typeof value === "string" ? value.trim().toLowerCase().replace(/^\./, "") : "";
      if (!FILE_FORMATS.includes(extension)) throw new Error("Unsupported artwork extension: " + (extension || "(empty)") + ".");
      return extension;
    }))];
    const materials = readEntries(input.materials, "material", (entry, index) => {
      const name = cleanText(entry.name, "Material " + (index + 1) + " name", 80);
      const materialLimits = readLimits(entry, name, true);
      const intrinsicLimits = effectiveLimits({ minWidthCm: .01, maxWidthCm: 10000, minHeightCm: .01, maxHeightCm: 10000 }, materialLimits);
      if (!hasOverlap(intrinsicLimits)) throw new Error(name + " has a minimum above its maximum.");
      if (entry.active && !hasOverlap(effectiveLimits(limits, materialLimits))) throw new Error(name + " needs limits that overlap the global range.");
      return {
        name, description: cleanText(entry.description, name + " description", 180, false),
        gsm: decimal(entry.gsm, name + " GSM", 0, 10000, 0),
        ratePerSqm: decimal(entry.ratePerSqm, name + " rate", 0, 100000, 2), ...materialLimits
      };
    });
    const finishings = readEntries(input.finishings, "finishing", (entry, index) => {
      const name = cleanText(entry.name, "Finishing " + (index + 1) + " name", 80);
      if (!Object.hasOwn(PRICE_MODES, entry.pricing) || !Object.hasOwn(EFFECTS, entry.effect)) throw new Error(name + " has an invalid pricing model or preview effect.");
      return { name, pricing: entry.pricing, surcharge: decimal(entry.surcharge, name + " surcharge", 0, 100000, 2), effect: entry.effect };
    });
    return {
      ...limits, minOrderCharge: decimal(input.minOrderCharge, "Material minimum", 0, 100000, 2),
      currencySymbol: cleanText(input.currencySymbol, "Currency symbol", 8),
      maxFileSizeMb: decimal(input.maxFileSizeMb, "Maximum file size", .01, 100),
      allowedFormats, materials, finishings
    };
  }

  function getStorage(key, fallback) {
    const data = localStorage.getItem(key);
    return data === null ? fallback : JSON.parse(data);
  }

  function getHistory() {
    const orders = getStorage(HISTORY_KEY, []);
    return Array.isArray(orders) ? orders.filter((item) => item?.orderId && item.payload) : [];
  }

  async function request(action, options = {}) {
    const url = new URL(API_URL, location.href);
    if (url.origin !== location.origin) throw new ApiError("Set API_URL to a same-origin URL.");
    url.searchParams.set("action", action);
    let response;
    try { response = await fetch(url, { cache: "no-store", ...options }); }
    catch { throw new ApiError("Could not connect to the order service. Please try again."); }
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.ok !== true) {
      throw new ApiError(body?.error || "The order service returned an unexpected response.", response.status);
    }
    return body;
  }

  async function loadConfig() {
    const config = API_URL ? (await request("config")).config : getStorage(CONFIG_KEY, DEFAULTS);
    return normalizeConfig(config);
  }

  async function saveConfig(config, token) {
    if (API_URL) {
      return normalizeConfig((await request("save_config", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(config)
      })).config);
    }
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    return config;
  }

  async function submitOrder(payload, file) {
    if (API_URL) {
      const body = new FormData();
      body.append("payload", JSON.stringify(payload));
      if (file) body.append("artwork", file, file.name);
      return request("submit_order", { method: "POST", body });
    }
    const orders = getHistory();
    const existing = orders.find((item) => item.payload.requestId === payload.requestId);
    if (existing) return existing;
    const order = {
      orderId: "DEMO-" + payload.requestId.slice(0, 8).toUpperCase(),
      createdAt: new Date().toISOString(), payload, totalMinor: payload.expectedTotalMinor
    };
    localStorage.setItem(HISTORY_KEY, JSON.stringify([order, ...orders].slice(0, 50)));
    return order;
  }

  function calculateQuote(width, height, material, finishings, quantity, minimum) {
    const area = (width / 100) * (height / 100);
    const perimeter = (2 * (width + height)) / 100;
    const base = area * material.ratePerSqm;
    const materialMinor = toMinor(Math.max(base, minimum));
    const lines = finishings.map(({ name, pricing, surcharge }) => ({
      name, minor: toMinor(pricing === "flat" ? surcharge : perimeter * surcharge)
    }));
    const unitMinor = materialMinor + lines.reduce((subtotal, line) => subtotal + line.minor, 0);
    return { area, perimeter, materialMinor, lines, unitMinor, totalMinor: unitMinor * quantity, minimumApplied: base < minimum };
  }

  function renderRows(container, lines) {
    container.replaceChildren(...lines.map(([label, value]) => {
      const row = element("div");
      row.append(element("dt", "", label), element("dd", "", value));
      return row;
    }));
  }

  function dimensionError(value, min, max) {
    if (!Number.isFinite(value) || value <= 0) return "Enter a positive dimension.";
    if (value < min || value > max) return "Allowed range: " + formatNumber(min, 0, 8) + "–" + formatNumber(max, 0, 8) + " cm.";
    return "";
  }

  function validFileSignature(bytes, extension) {
    const matches = (values, offset = 0) => values.every((value, index) => bytes[index + offset] === value);
    const starts = (value, offset = 0) => matches(Array.from(value, (char) => char.charCodeAt(0)), offset);
    switch (extension) {
      case "pdf": return starts("%PDF-");
      case "ai": return starts("%PDF-") || starts("%!PS-Adobe");
      case "eps": return starts("%!PS-Adobe") || matches([0xc5, 0xd0, 0xd3, 0xc6]);
      case "png": return matches([137, 80, 78, 71, 13, 10, 26, 10]);
      case "jpg": case "jpeg": return matches([255, 216, 255]);
      case "webp": return starts("RIFF") && starts("WEBP", 8);
      case "tif": case "tiff": return matches([73, 73, 42, 0]) || matches([77, 77, 0, 42]) || matches([73, 73, 43, 0]) || matches([77, 77, 0, 43]);
      default: return false;
    }
  }

  function loadRaster(fileUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error("The image could not be opened. Export it again and try uploading the new file."));
      image.src = fileUrl;
    });
  }

function renderPreview(width, height, effects, guides, artwork, compact, surface = "vinyl") {
    const svg = $("banner-svg");
    const viewWidth = compact ? 396 : 630;
    const viewHeight = compact ? 273 : 398;
    svg.setAttribute("viewBox", "0 0 " + viewWidth + " " + viewHeight);
    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
      svg.setAttribute("aria-label", "Enter dimensions to preview your banner");
      svg.innerHTML = '<text class="stage-label" x="50%" y="50%" text-anchor="middle" font-size="15">Enter dimensions to preview your banner</text>';
      return;
    }

    const scale = Math.min((viewWidth - (compact ? 77 : 108)) / width, (viewHeight - 95) / height);
    const w = width * scale;
    const h = height * scale;
    const x = (viewWidth - w) / 2 + 10;
    const y = (viewHeight - h) / 2 + 12;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const endX = x + w;
    const endY = y + h;
    const fontSize = Math.min(w * .137, h * .274);
    const detailSize = Math.min(w, h);
    const edge = Math.min(9, detailSize * .12);
    const sleeve = Math.min(24, h * .14);
    const margin = Math.min(detailSize / 3, 2 * scale);
    const bleed = Math.min(16, scale);
    const rect = (rx, ry, rw, rh, attributes = "") =>
      `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" ${attributes}/>`;

    const eyelets = [];
    const radius = Math.min(compact ? 6.2 : 7, detailSize * .07);
    const hole = radius * .49;
    if (effects.has("eyelets") && detailSize > 4) {
      const inset = Math.min(detailSize * .20, Math.max(radius + 1, edge * 1.45));
      const columns = Math.min(12, Math.max(2, Math.round(width / 46) + 1));
      const rows = Math.min(9, Math.max(2, Math.round(height / 46) + 1));
      for (let column = 0; column < columns; column++) {
        const px = x + inset + (w - 2 * inset) * column / (columns - 1);
        eyelets.push([px, y + inset], [px, endY - inset]);
      }
      for (let row = 1; row < rows - 1; row++) {
        const py = y + inset + (h - 2 * inset) * row / (rows - 1);
        eyelets.push([x + inset, py], [endX - inset, py]);
      }
    }

    const holes = eyelets.map(([px, py]) => `<circle cx="${px}" cy="${py}" r="${hole}" fill="black"/>`).join("");
    const defs = `<defs>
      <clipPath id="banner-trim">${rect(x, y, w, h, 'rx="1.5"')}</clipPath>
      <mask id="banner-perforations" maskUnits="userSpaceOnUse" x="0" y="0" width="${viewWidth}" height="${viewHeight}">
        ${rect(x, y, w, h, 'fill="white"')}${holes}
      </mask>
      <linearGradient id="sample-ink" x1="0" y1="0" x2="1" y2="1">
        <stop stop-color="#282945"/><stop offset="1" stop-color="#151526"/>
      </linearGradient>
      <linearGradient id="sample-ribbon" x1=".05" y1="1" x2=".88" y2="0">
        <stop stop-color="#9d203a"/><stop offset=".51" stop-color="#f94931"/><stop offset="1" stop-color="#ffab65"/>
      </linearGradient>
      <linearGradient id="vinyl-gloss" x1="0" y1="0" x2=".7" y2="1">
        <stop stop-color="white" stop-opacity=".17"/><stop offset=".32" stop-color="white" stop-opacity="0"/>
        <stop offset=".61" stop-color="white" stop-opacity=".08"/><stop offset="1" stop-color="#111121" stop-opacity=".14"/>
      </linearGradient>
      <pattern id="mesh-surface" width="4.4" height="4.4" patternUnits="userSpaceOnUse">
        <circle cx="2.2" cy="2.5" r="1.33" fill="#fffbef" opacity=".29"/>
        <circle cx="2.2" cy="2" r="1.24" fill="#10101b" opacity=".65"/>
      </pattern>
      <pattern id="fabric-surface" width="3.4" height="3.4" patternUnits="userSpaceOnUse">
        <path d="M0 .6h3.4M.65 0v3.4" stroke="#f4f1eb" stroke-opacity=".19" stroke-width=".55"/>
        <path d="M0 2h3.4M2 0v3.4" stroke="#171523" stroke-opacity=".22" stroke-width=".65"/>
      </pattern>
      <linearGradient id="sleeve-gradient" x2="0" y2="100%">
        <stop stop-color="#191622" stop-opacity=".78"/><stop offset=".3" stop-color="#fff2dd" stop-opacity=".42"/>
        <stop offset=".55" stop-color="#fff2dd" stop-opacity=".13"/><stop offset=".9" stop-color="#191622" stop-opacity=".66"/>
        <stop offset="1" stop-color="#191622" stop-opacity=".25"/>
      </linearGradient>
      <linearGradient id="metal-gradient" x1=".15" y1="0" x2=".75" y2="1">
        <stop stop-color="#fff"/><stop offset=".28" stop-color="#a7abba"/><stop offset=".47" stop-color="#eef0f3"/>
        <stop offset=".66" stop-color="#646779"/><stop offset=".82" stop-color="#d9dce3"/><stop offset="1" stop-color="#9497a6"/>
      </linearGradient>
      <filter id="banner-shadow" x="-15%" y="-25%" width="130%" height="150%">
        <feDropShadow dx="2" dy="10" stdDeviation="8" flood-color="#080912" flood-opacity=".55"/>
        <feDropShadow dx="0" dy="2" stdDeviation="1.4" flood-color="#080912" flood-opacity=".65"/>
      </filter>
    </defs>`;

    const dims = `<g class="stage-rulers" fill="none" stroke-width="1">
      <path d="M${x} ${y - 12}V${y - 24}M${endX} ${y - 12}V${y - 24}M${x} ${y - 18}H${endX}
        M${x - 13} ${y}H${x - 25}M${x - 13} ${endY}H${x - 25}M${x - 19} ${y}V${endY}"/>
      </g><g class="stage-label" font-size="13" font-weight="650" text-anchor="middle">
        <text x="${cx}" y="${y - 28}">${formatNumber(width, 0, 5)} cm</text>
        <text transform="translate(${x - 27} ${cy}) rotate(-90)">${formatNumber(height, 0, 5)} cm</text>
      </g>`;

    const sample = `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 500 250" preserveAspectRatio="none">
      <path fill="url(#sample-ink)" d="M0 0h500v250H0z"/>
      <path fill="#373557" d="M265 0h235v250H176L322 78z"/>
      <path fill="url(#sample-ribbon)" d="M428 0h72v64L353 250H229l64-83h48L452 24z"/>
      <path fill="#ffceb0" d="M428 0h72L453 55h-70z"/>
      <path fill="#a02d49" d="M293 167h48l-64 83h-48z"/>
      <path fill="#f87651" d="M428 250h72V133l-43 55h19z"/>
      <path d="M287 0 171 148m258-25-98 127M0 43h264" stroke="#ffd5b0" stroke-opacity=".22" fill="none"/>
      <path d="M24 24h13m-6.5-6.5v13M464 224h13m-6.5-6.5v13" stroke="#fff1df" stroke-opacity=".75" stroke-width="1.5"/>
    </svg>
    <g fill="#fff5e5" font-family="'Segoe UI', sans-serif" font-weight="850" font-size="${fontSize}" letter-spacing="-.045em">
      <text x="${x + w * .09}" y="${y + h * .49}">MAKE IT</text>
      <text x="${x + w * .09}" y="${y + h * .76}">BIG<tspan fill="#ff9b6a">.</tspan></text>
    </g>`;
    const artworkImage = artwork?.url ? rect(x, y, w, h, 'fill="#f6f3f0"') +
      `<image id="preview-image" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"/>` : sample;
    const texture = { vinyl: "vinyl-gloss", mesh: "mesh-surface", fabric: "fabric-surface" }[surface];

    let finish = "";
    if (effects.has("hem")) {
      const stitch = (inset, attributes) => rect(x + inset, y + inset, w - 2 * inset, h - 2 * inset,
        'rx="1.5" fill="none" stroke-dasharray="3 2" ' + attributes);
      finish += `<g class="hem-stitches">
        ${stitch(edge * .52, 'stroke="#10101d" stroke-opacity=".74" stroke-width="1.6"')}
        ${stitch(edge * .73, 'stroke="#ffefde" stroke-opacity=".8" stroke-width=".8"')}
      </g>`;
    }
    if (effects.has("pocket_top") || effects.has("pocket_both")) {
      const sleeveArt = (top) => `<g class="pole-sleeve">
        ${rect(x, top, w, sleeve, 'fill="url(#sleeve-gradient)"')}
        <path d="M${x} ${top + sleeve * .86}H${endX}" stroke="#fff5e6" stroke-opacity=".83" stroke-width="1" stroke-dasharray="4 3"/>
      </g>`;
      finish += sleeveArt(y);
      if (effects.has("pocket_both")) finish += sleeveArt(endY - sleeve);
    }

    const ringArt = eyelets.map(([px, py]) => {
      const ring = (r) => `M${-r} 0a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0z`;
      return `<g class="metal-eyelet" transform="translate(${px} ${py})">
        <path d="${ring(radius + .6)}${ring(hole)}" fill="#191721" opacity=".66"/>
        <path d="${ring(radius)}${ring(hole)}" fill="url(#metal-gradient)" stroke="#30313f" stroke-width=".42"/>
        <circle r="${hole + .32}" fill="none" stroke="#fbf7ee" stroke-opacity=".8" stroke-width=".55"/>
      </g>`;
    }).join("");

    const guideMarks = guides ?
      rect(x - bleed, y - bleed, w + bleed * 2, h + bleed * 2, 'fill="none" stroke="#ff9ee0" stroke-width="1.1" stroke-dasharray="4 3"') +
      rect(x + margin, y + margin, w - 2 * margin, h - 2 * margin, 'fill="none" stroke="#1b2440" stroke-width="2.3" stroke-dasharray="5 3"') +
      rect(x + margin, y + margin, w - 2 * margin, h - 2 * margin, 'fill="none" stroke="#abf9e2" stroke-width="1.2" stroke-dasharray="5 3"') +
      `<text class="stage-label" x="${cx}" y="${viewHeight - 9}" font-size="11" text-anchor="middle"><tspan fill="#abf9e2">Safe margin</tspan> / <tspan fill="#ff9ee0">Bleed</tspan></text>` : "";

    svg.setAttribute("aria-label", describeSize(width, height) + " banner. " + (artwork?.url ? "Uploaded image." : "Sample artwork.") + (guides ? " Safe margin and bleed shown." : ""));
    svg.innerHTML = defs + dims + `<g filter="url(#banner-shadow)">
      <g clip-path="url(#banner-trim)" mask="url(#banner-perforations)">
        ${artworkImage}
        ${rect(x, y, w, h, 'class="banner-texture" fill="url(#' + texture + ')"')}
        ${finish}
        ${rect(x, y, w, h, 'rx="1.5" fill="none" stroke="#fff6e5" stroke-opacity=".55" stroke-width="1.3"')}
      </g>
      <g fill-rule="evenodd">${ringArt}</g>
    </g>` + guideMarks;
    if (artwork?.url) svg.querySelector("#preview-image").setAttribute("href", artwork.url);
  }

  const MATERIAL_VISUALS = {
    frontlit: { surface: "vinyl", badge: "Popular" },
    blockout: { surface: "vinyl", badge: "Blockout" },
    mesh: { surface: "mesh", badge: "Wind-proof" },
    fabric: { surface: "fabric", badge: "Low Glare" }
  };
  const materialVisual = (id) => Object.hasOwn(MATERIAL_VISUALS, id) ? MATERIAL_VISUALS[id] : { surface: "vinyl" };

  const FINISHING_ICONS = {
    none: '<path d="M6 12h12m-6-6v12"/>',
    hem: '<path d="M4 20V4h16M8 18v-2m0-3v-2m0-3h2m3 0h2m3 0h2"/>',
    pocket_top: '<path d="M4 10V7h15a2 2 0 1 1 0 4H4m0 0v7h15v-7"/>',
    pocket_both: '<path d="M4 7h15a2 2 0 1 1 0 4H4m0-4v10h15a2 2 0 1 0 0-4H4m15-2v2"/>',
    eyelets: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3.5"/>'
  };

  function renderMaterials(container, materials, selected, currency) {
    container.replaceChildren(...materials.map((material) => {
      const card = element("label", "material-card");
      const input = element("input");
      input.type = "radio";
      input.name = "material";
      input.value = material.id;
      input.checked = material.id === selected;
      const { surface, badge } = materialVisual(material.id);
      const top = element("span", "material-top");
      const swatch = element("span", "material-swatch");
      swatch.dataset.surface = surface;
      swatch.setAttribute("aria-hidden", "true");
      if (badge === "Blockout") swatch.classList.add("swatch-blockout");
      top.append(swatch);
      if (badge) top.append(element("span", "material-badge", badge));
      input.className = "material-choice";
      const description = element("span");
      const extra = material.gsm && !/gsm/i.test(material.name) ? (material.gsm + "gsm · ") : "";
      description.append(element("strong", "", material.name), element("small", "", extra + material.description));
      card.append(top, input, description, element("span", "material-rate", rate(material.ratePerSqm, currency) + " / m²"));
      return card;
    }));
    if (!materials.length) container.append(element("p", "muted small", "No materials are currently available."));
  }

  function renderFinishings(container, finishings, selected, currency) {
    container.replaceChildren(...finishings.map((finishing) => {
      const option = element("label", "finishing-row");
      const input = element("input");
      input.type = "checkbox";
      input.name = "finishing";
      input.value = finishing.id;
      input.checked = selected.has(finishing.id);
      const suffix = finishing.pricing === "flat" ? " / banner" : " / perimeter m";
      const icon = element("span", "finishing-icon");
      icon.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24">' + FINISHING_ICONS[finishing.effect] + '</svg>';
      option.append(input, icon, element("strong", "", finishing.name), element("span", "finishing-rate", "+" + rate(finishing.surcharge, currency) + suffix));
      return option;
    }));
    if (!finishings.length) container.append(element("p", "muted small", "No finishing options are currently available."));
  }

  function startCustomer(initialConfig) {
    let config = initialConfig;
    let unit = "cm";
    let width = 200;
    let height = 100;
    let materialId = "";
    let selected = new Set();
    let artwork = null;
    let artworkError = "";
    let fileCheck = 0;
    let checkingFile = false;
    let printGuides = false;
    let quote = null;
    let fits = false;
    let currentQuantity = 1;
    let submitting = false;
    let lastAttempt = null;
    let refreshing = false;

    const widthInput = $("width");
    const heightInput = $("height");
    const quantityInput = $("quantity");
    const fileInput = $("artwork");
    const previewMedia = matchMedia("(max-width: 465px)");
    const sceneButtons = all(".scene-switcher button");
    const previewStage = $("preview-stage");
    const orderDialog = $("order-dialog");
    const historyDialog = $("history-dialog");
    let activeMaterials = [];
    let activeFinishings = [];

    function syncSizeInputs() {
      widthInput.value = Number.isFinite(width) ? String(Number((width / CM_PER_UNIT[unit]).toFixed(10))) : "";
      heightInput.value = Number.isFinite(height) ? String(Number((height / CM_PER_UNIT[unit]).toFixed(10))) : "";
      all(".unit-suffix").forEach((node) => { node.textContent = unit; });
      all("[data-unit]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.unit === unit)));
    }

    function fileRuleError(file) {
      const extension = fileExtension(file.name);
      if (!config.allowedFormats.includes(extension)) return "Allowed formats: " + config.allowedFormats.join(", ").toUpperCase() + ".";
      if (!file.size) return "This file is empty. Choose another file.";
      if (file.size > config.maxFileSizeMb * BYTES_PER_MB) return "Choose a file no larger than " + formatNumber(config.maxFileSizeMb, 0, 8) + " MB.";
      if (new TextEncoder().encode(file.name).length > 255 || /[\\/\x00-\x1f\x7f]/.test(file.name) || file.name.includes("\\")) return "Choose a file with a valid name under 256 bytes.";
      return "";
    }

    function updateOptions(firstLoad = false) {
      activeMaterials = config.materials.filter((item) => item.active);
      activeFinishings = config.finishings.filter((item) => item.active);
      if (!activeMaterials.some((item) => item.id === materialId)) materialId = activeMaterials[0]?.id || "";
      let hasPocket = false;
      selected = new Set(activeFinishings.filter((item) => {
        if (!selected.has(item.id)) return false;
        if (!pocket(item.effect)) return true;
        if (hasPocket) return false;
        hasPocket = true;
        return true;
      }).map((item) => item.id));
      const limits = effectiveLimits(config, activeMaterials.find((item) => item.id === materialId));
      if (firstLoad) {
        width = Math.max(limits.minWidthCm, Math.min(width, limits.maxWidthCm));
        height = Math.max(limits.minHeightCm, Math.min(height, limits.maxHeightCm));
        syncSizeInputs();
      }
      fileInput.accept = config.allowedFormats.map((item) => "." + item).join(",");
      $("file-rules").textContent = config.allowedFormats.join(" · ").toUpperCase() + " · Up to " + formatNumber(config.maxFileSizeMb, 0, 8) + " MB";
      renderMaterials($("materials"), activeMaterials, materialId, config.currencySymbol);
      renderFinishings($("finishings"), activeFinishings, selected, config.currencySymbol);
      if (artwork) chooseArtwork(artwork.file);
      else update();
    }

    async function reloadConfig() {
      if (refreshing) return;
      refreshing = true;
      try {
        const next = await loadConfig();
        if (JSON.stringify(config) !== JSON.stringify(next)) {
          config = next;
          updateOptions();
        }
        message($("page-error"), "");
      } catch (error) {
        message($("page-error"), error.message);
      } finally {
        refreshing = false;
      }
    }

    function update() {
      const material = activeMaterials.find((item) => item.id === materialId);
      const finishings = activeFinishings.filter((item) => selected.has(item.id));
      const limits = effectiveLimits(config, material);
      const widthError = dimensionError(width, limits.minWidthCm, limits.maxWidthCm);
      const heightError = dimensionError(height, limits.minHeightCm, limits.maxHeightCm);
      message($("width-error"), widthError);
      message($("height-error"), heightError);
      widthInput.setAttribute("aria-invalid", String(Boolean(widthError)));
      heightInput.setAttribute("aria-invalid", String(Boolean(heightError)));
      $("dimension-limits").textContent = "Width " + formatNumber(limits.minWidthCm, 0, 8) + "–" + formatNumber(limits.maxWidthCm, 0, 8) +
        " cm · Height " + formatNumber(limits.minHeightCm, 0, 8) + "–" + formatNumber(limits.maxHeightCm, 0, 8) + " cm";
      all("[data-size]").forEach((button) => {
        const [w, h] = button.dataset.size.split(",").map(Number);
        button.disabled = Boolean(dimensionError(w, limits.minWidthCm, limits.maxWidthCm) || dimensionError(h, limits.minHeightCm, limits.maxHeightCm));
        button.title = button.disabled ? "Outside the current size limits" : "";
        button.setAttribute("aria-pressed", String(width === w && height === h));
      });

      currentQuantity = sizeInput(quantityInput);
      const quantityValid = Number.isInteger(currentQuantity) && currentQuantity >= 1 && currentQuantity <= 999;
      quantityInput.setAttribute("aria-invalid", String(!quantityValid));
      message($("quantity-error"), quantityValid ? "" : "Enter a whole quantity between 1 and 999.");
      $("decrease-quantity").disabled = quantityValid && currentQuantity === 1;
      $("increase-quantity").disabled = quantityValid && currentQuantity === 999;
      fits = Boolean(material && !widthError && !heightError && quantityValid);
      quote = fits ? calculateQuote(width, height, material, finishings, currentQuantity, config.minOrderCharge) : null;
      const price = (value) => money(value, config.currencySymbol);
      $("quote-area").textContent = quote ? describeArea(quote.area) : "—";
      $("quote-perimeter").textContent = quote ? formatNumber(quote.perimeter, 2, 10) + " m" : "—";
      $("quote-rate").textContent = material ? rate(material.ratePerSqm, config.currencySymbol) + " / m²" : "—";
      const lines = quote ? [
        [quote.minimumApplied ? "Material / banner (minimum)" : "Material / banner", price(quote.materialMinor)],
        ...quote.lines.map((line) => [line.name, price(line.minor)]),
        ...(!quote.lines.length ? [["Finishing", price(0)]] : []),
        ...(currentQuantity > 1 ? [["Price / banner", price(quote.unitMinor)]] : [])
      ] : [];
      renderRows($("quote-lines"), lines);
      message($("quote-error"), quote ? artworkError ? "Remove or replace the artwork to continue." : checkingFile ? "Checking artwork…" : "" :
        material ? "Check the highlighted fields to see your quote." : "Choose an available material to continue.");
      const displayTotal = quote ? price(quote.totalMinor) : "—";
      $("total").textContent = displayTotal;
      $("preview-total").textContent = displayTotal;
      $("checkout").disabled = !quote || Boolean(artworkError) || checkingFile || submitting;
      $("preview-area").textContent = Number.isFinite(width * height) && width > 0 && height > 0 ? describeArea((width / 100) * (height / 100)) : "— m²";
      const previewLegend = artwork?.url && !artworkError ? "Your artwork" : artwork && !artworkError ? "Sample preview · File attached" : "Sample artwork";
      $("preview-legend").replaceChildren(element("i"), document.createTextNode(previewLegend));
      renderPreview(width, height, new Set(finishings.map((item) => item.effect)), printGuides,
        artworkError ? null : artwork, previewMedia.matches, materialVisual(materialId).surface);

      message($("artwork-error"), artworkError);
      $("file-selected").hidden = !artwork;
      $("file-name").textContent = artwork ? artwork.file.name : "";
      const dpi = artwork?.pixels && !artworkError && width > 0 && height > 0 ?
        Math.min(artwork.pixels.width / (width / 2.54), artwork.pixels.height / (height / 2.54)) : Infinity;
      message($("artwork-warning"), dpi < 150 ? "About " + formatNumber(dpi, 0, 1) + " DPI at this size. Aim for 150 DPI for sharper print." :
        artwork && !artwork.url && !artworkError ? "This file is attached. Image previews are available for PNG, JPEG, and WebP." : "");
    }

    async function chooseArtwork(file) {
      const selection = ++fileCheck;
      if (artwork?.url) URL.revokeObjectURL(artwork.url);
      artwork = file ? { file } : null;
      artworkError = file ? fileRuleError(file) : "";
      checkingFile = Boolean(file && !artworkError);
      update();
      if (!checkingFile) return;
      let url = "";
      try {
        const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
        const extension = fileExtension(file.name);
        if (!validFileSignature(signature, extension)) throw new Error("The file contents do not match the ." + extension + " extension.");
        let pixels;
        if (RASTER_FORMATS.includes(extension)) {
          const mime = extension === "jpg" || extension === "jpeg" ? "image/jpeg" : "image/" + extension;
          url = URL.createObjectURL(file.slice(0, file.size, mime));
          pixels = await loadRaster(url);
        }
        if (selection === fileCheck) {
          artwork = { file, url, pixels };
          artworkError = fileRuleError(file);
          url = "";
        }
      } catch (error) {
        if (selection === fileCheck) artworkError = error.message;
      } finally {
        if (url) URL.revokeObjectURL(url);
        if (selection === fileCheck) {
          checkingFile = false;
          update();
        }
      }
    }

    function history() {
      try {
        const orders = getHistory();
        $("history-count").textContent = orders.length;
        $("history-list").replaceChildren(...orders.map((order) => {
          const card = element("article", "history-entry");
          const data = order.payload;
          card.append(
            element("strong", "", order.orderId + " · " + money(order.totalMinor, data.currencySymbol)),
            element("p", "", describeSize(data.widthCm, data.heightCm) + " · " + data.quantity + " banner" + (data.quantity === 1 ? "" : "s")),
            element("p", "", new Date(order.createdAt).toLocaleString())
          );
          return card;
        }));
        if (!orders.length) $("history-list").append(element("p", "muted", "Add a banner to order to see it here."));
      } catch {
        $("history-list").replaceChildren(element("p", "field-error", "Demo history could not be read in this browser."));
      }
    }

    function showReceipt(payload) {
      const material = activeMaterials.find((item) => item.id === payload.materialId);
      const finishings = activeFinishings.filter((item) => payload.finishingIds.includes(item.id));
      const details = [
        ["Size", describeSize(payload.widthCm, payload.heightCm)],
        ["Material", material.name],
        ["Finishing", finishings.map((item) => item.name).join(", ") || "None"],
        ["Artwork", payload.artwork?.name || (payload.artworkNotes ? "Instructions included" : "To be supplied")],
        ["Quantity", formatNumber(payload.quantity)],
        ["Total", money(payload.expectedTotalMinor, payload.currencySymbol)]
      ];
      renderRows($("receipt-lines"), details);
      $("payload-preview").textContent = JSON.stringify(payload, null, 2);
      $("payload-caption").textContent = "JSON in the multipart payload field. Any artwork file is sent in the artwork field.";
      $("receipt-label").textContent = API_URL ? "PRINTYARD ORDER" : "PRINTYARD DEMO";
      $("order-dialog-title").textContent = "Order summary";
      $("retry-order").hidden = true;
      orderDialog.querySelector("details").open = false;
      orderDialog.showModal();
    }

    async function sendAttempt(attempt) {
      if (submitting) return;
      submitting = true;
      update();
      $("retry-order").hidden = true;
      const status = $("order-status");
      status.className = "receipt-status pending";
      status.textContent = API_URL ? "Submitting your order…" : "Saving your demo order…";
      try {
        const receipt = await submitOrder(attempt.payload, attempt.file);
        lastAttempt = null;
        status.className = "receipt-status";
        status.textContent = (API_URL ? "Order received · " : "Demo order saved · ") + receipt.orderId;
        if (!API_URL) history();
      } catch (error) {
        status.className = "receipt-status failure";
        status.textContent = error.message;
        const retryable = !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
        $("retry-order").hidden = !retryable;
        if (!retryable) lastAttempt = null;
        if (error.status === 409 || error.status === 422) await reloadConfig();
      } finally {
        submitting = false;
        update();
      }
    }

    widthInput.addEventListener("input", () => {
      width = roundedDimension(sizeInput(widthInput) * CM_PER_UNIT[unit]);
      update();
    });
    heightInput.addEventListener("input", () => {
      height = roundedDimension(sizeInput(heightInput) * CM_PER_UNIT[unit]);
      update();
    });
    all("[data-unit]").forEach((button) => button.addEventListener("click", () => {
      unit = button.dataset.unit;
      syncSizeInputs();
      update();
    }));
    all("[data-size]").forEach((button) => button.addEventListener("click", () => {
      [width, height] = button.dataset.size.split(",").map(Number);
      syncSizeInputs();
      update();
    }));
    $("materials").addEventListener("change", (event) => {
      materialId = event.target.value;
      update();
    });
    $("finishings").addEventListener("change", (event) => {
      const id = event.target.value;
      const current = activeFinishings.find((item) => item.id === id);
      if (!event.target.checked) selected.delete(id);
      else {
        if (pocket(current.effect)) {
          all('input[name="finishing"]', $("finishings")).forEach((input) => {
            if (input.value !== id && activeFinishings.some((item) => item.id === input.value && pocket(item.effect))) {
              selected.delete(input.value);
              input.checked = false;
            }
          });
        }
        selected.add(id);
      }
      update();
    });
    $("guides").addEventListener("click", () => {
      printGuides = !printGuides;
      $("guides").setAttribute("aria-pressed", String(printGuides));
      update();
    });
    sceneButtons.forEach((button) => button.addEventListener("click", () => {
      previewStage.dataset.scene = button.dataset.scene;
      sceneButtons.forEach((option) => option.setAttribute("aria-pressed", String(option === button)));
    }));
    previewMedia.addEventListener("change", update);

    quantityInput.addEventListener("input", update);
    const changeQuantity = (direction) => {
      const quantity = sizeInput(quantityInput);
      quantityInput.value = Math.min(999, Math.max(1, Number.isInteger(quantity) ? quantity + direction : 1));
      update();
    };
    $("decrease-quantity").addEventListener("click", () => changeQuantity(-1));
    $("increase-quantity").addEventListener("click", () => changeQuantity(1));

    const dropZone = $("drop-zone");
    fileInput.addEventListener("change", () => chooseArtwork(fileInput.files[0]));
    ["dragenter", "dragover"].forEach((eventName) => dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropZone.classList.add("dragging");
    }));
    dropZone.addEventListener("dragleave", (event) => {
      if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove("dragging");
    });
    dropZone.addEventListener("drop", (event) => {
      event.preventDefault();
      dropZone.classList.remove("dragging");
      if (event.dataTransfer.files.length) {
        fileInput.value = "";
        chooseArtwork(event.dataTransfer.files[0]);
      }
    });
    $("remove-file").addEventListener("click", () => {
      fileInput.value = "";
      chooseArtwork(null);
      fileInput.focus();
    });

    $("order-form").addEventListener("submit", (event) => {
      event.preventDefault();
      if (!fits || artworkError || checkingFile || submitting || orderDialog.open) return;
      const file = artwork?.file || null;
      const payload = {
        requestId: newId(),
        widthCm: width,
        heightCm: height,
        materialId,
        finishingIds: activeFinishings.filter((item) => selected.has(item.id)).map((item) => item.id),
        quantity: currentQuantity,
        artwork: file ? { name: file.name, size: file.size } : null,
        artworkNotes: $("artwork-notes").value.trim(),
        currencySymbol: config.currencySymbol,
        expectedTotalMinor: quote.totalMinor
      };
      const comparable = JSON.stringify({ ...payload, requestId: "" });
      if (!lastAttempt || lastAttempt.comparable !== comparable || lastAttempt.file !== file) lastAttempt = { payload, file, comparable };
      showReceipt(lastAttempt.payload);
      sendAttempt(lastAttempt);
    });
    $("retry-order").addEventListener("click", () => { if (lastAttempt) sendAttempt(lastAttempt); });
    $("history-button").addEventListener("click", () => { history(); historyDialog.showModal(); });

    if (API_URL) {
      document.addEventListener("visibilitychange", () => { if (!document.hidden) reloadConfig(); });
      window.addEventListener("pageshow", (event) => { if (event.persisted) reloadConfig(); });
    } else {
      window.addEventListener("storage", (event) => {
        if (event.key === CONFIG_KEY || event.key === null) reloadConfig();
        if (event.key === HISTORY_KEY || event.key === null) history();
      });
      window.addEventListener("pageshow", (event) => { if (event.persisted) { reloadConfig(); history(); } });
      $("history-button").hidden = false;
      history();
    }

    updateOptions(true);
    $("customer-content").hidden = false;
  }

  function makeField(label, name, value, options = {}) {
    const field = element("label", "field" + (options.wide ? " full-field" : ""), label);
    const input = element(options.choices ? "select" : "input");
    input.dataset.field = name;
    if (options.choices) {
      Object.entries(options.choices).forEach(([key, description]) => {
        const option = element("option", "", description);
        option.value = key;
        input.append(option);
      });
    } else {
      input.type = options.type || "text";
      if (options.maxLength) input.maxLength = options.maxLength;
      if (options.step) {
        input.step = options.step;
        input.inputMode = options.step === "1" ? "numeric" : "decimal";
      }
    }
    input.value = value ?? "";
    field.append(input);
    return field;
  }

  function startAdmin(initialConfig) {
    const form = $("admin-form");
    const materialContainer = $("admin-materials");
    const finishingContainer = $("admin-finishings");
    const numericGlobals = [...LIMIT_FIELDS, "minOrderCharge", "maxFileSizeMb"];
    const errorNode = $("admin-error");
    let toastTimer;

    function showToast(text, storefront = false) {
      $("toast-message").textContent = text;
      $("toast-link").hidden = !storefront;
      $("toast").hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { $("toast").hidden = true; }, 6500);
    }

    function adminError(text) {
      message(errorNode, text);
      if (text) errorNode.focus();
    }

    function renderRecord(record, isMaterial, open = false) {
      const row = element("div", "admin-record");
      row.dataset.recordId = record.id;
      const header = element("div", "record-header");
      const toggle = element("button", "record-toggle");
      toggle.type = "button";
      const recordTitle = element("span", "record-title");
      const meta = element("span", "record-meta");
      const toggleText = element("span");
      toggleText.append(recordTitle, meta);
      toggle.append(element("span", "record-chevron"), toggleText);
      const statusSwitch = element("label", "status-switch");
      const statusInput = element("input");
      statusInput.type = "checkbox";
      statusInput.setAttribute("role", "switch");
      statusInput.dataset.field = "active";
      statusInput.checked = record.active;
      const statusText = element("span");
      statusSwitch.append(statusInput, statusText);
      header.append(toggle, statusSwitch);
      if (isMaterial) {
        const remove = element("button", "icon-button");
        remove.type = "button";
        remove.title = "Delete material";
        remove.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16m-2 0-1 13H7L6 7m3 0V4h6v3m-5 4v5m4-5v5"/></svg>';
        remove.addEventListener("click", () => {
          const target = row.nextElementSibling || row.previousElementSibling;
          row.remove();
          showEmpty(materialContainer, true);
          updateKpis();
          (target?.querySelector(".record-toggle") || $("add-material")).focus();
          showToast("Material removed from the draft. Save changes to apply.");
        });
        header.append(remove);
      }

      const body = element("div", "record-fields");
      body.id = (isMaterial ? "material-fields-" : "finishing-fields-") + record.id;
      const fields = element("div", "field-grid");
      const nameLabel = makeField("Name", "name", record.name, { maxLength: 80, wide: true });
      fields.append(nameLabel);
      if (isMaterial) {
        fields.append(
          makeField("Description", "description", record.description, { maxLength: 180, wide: true }),
          makeField("GSM", "gsm", record.gsm, { type: "number", step: "1" }),
          makeField("Price per m²", "ratePerSqm", record.ratePerSqm, { type: "number", step: ".01" })
        );
        const overrides = element("details", "inline-details");
        const dimensions = element("div", "field-grid");
        const labels = ["Min. width (cm)", "Max. width (cm)", "Min. height (cm)", "Max. height (cm)"];
        LIMIT_FIELDS.forEach((key, index) => dimensions.append(makeField(labels[index], key, record[key], { type: "number", step: "any" })));
        overrides.append(element("summary", "", "Material size limits"), element("p", "muted small", "Leave blank to use the global limit."), dimensions);
        body.append(fields, overrides);
      } else {
        fields.append(
          makeField("Pricing model", "pricing", record.pricing, { choices: PRICE_MODES }),
          makeField("Surcharge", "surcharge", record.surcharge, { type: "number", step: ".01" }),
          makeField("Preview effect", "effect", record.effect, { choices: EFFECTS, wide: true })
        );
        body.append(fields);
      }
      row.append(header, body);
      toggle.setAttribute("aria-controls", body.id);
      function expand(expanded) {
        toggle.setAttribute("aria-expanded", String(expanded));
        body.hidden = !expanded;
      }
      expand(open);
      toggle.addEventListener("click", () => expand(body.hidden));

      function syncHeader() {
        const name = nameLabel.querySelector("input").value.trim() || (isMaterial ? "New material" : "New finishing option");
        const currency = $("currencySymbol").value.trim() || "$";
        const unitPrice = body.querySelector('[data-field="' + (isMaterial ? "ratePerSqm" : "surcharge") + '"]').valueAsNumber;
        const suffix = isMaterial ? " / m²" : body.querySelector('[data-field="pricing"]').value === "flat" ? " / banner" : " / perimeter m";
        recordTitle.textContent = name;
        meta.textContent = Number.isFinite(unitPrice) ? rate(unitPrice, currency) + suffix : "Enter a rate";
        statusText.textContent = statusInput.checked ? "Active" : "Inactive";
        statusInput.setAttribute("aria-label", name + " availability");
        header.querySelector(".icon-button")?.setAttribute("aria-label", "Delete " + name);
      }
      row.syncHeader = syncHeader;
      syncHeader();
      row.addEventListener("input", syncHeader);
      row.addEventListener("change", syncHeader);
      return row;
    }

    function showEmpty(container, isMaterial) {
      container.querySelector(".empty-records")?.remove();
      if (!container.children.length) {
        container.append(element("p", "empty-records muted small", isMaterial ? "No materials yet." : "No finishing options yet."));
      }
    }

    function updateKpis() {
      const materials = all(".admin-record", materialContainer).filter((row) => row.querySelector('[data-field="active"]').checked);
      const finishings = all('[data-field="active"]:checked', finishingContainer);
      const rates = materials.map((row) => row.querySelector('[data-field="ratePerSqm"]').valueAsNumber)
        .filter((value) => Number.isFinite(value) && value >= 0);
      const currency = $("currencySymbol").value.trim() || "$";
      const low = Math.min(...rates);
      const high = Math.max(...rates);
      const width = $("maxWidthCm").valueAsNumber;
      const height = $("maxHeightCm").valueAsNumber;
      $("kpi-materials").textContent = materials.length;
      $("kpi-finishings").textContent = finishings.length;
      $("kpi-rate").textContent = rates.length ? [low, ...(low === high ? [] : [high])].map((value) => rate(value, currency)).join(" – ") : "—";
      $("kpi-size").textContent = width > 0 && height > 0 ? describeSize(width, height) : "—";
    }

    function setDraft(config) {
      numericGlobals.forEach((field) => { $(field).value = config[field]; });
      $("currencySymbol").value = config.currencySymbol;
      $("allowedFormats").value = config.allowedFormats.join(", ");
      materialContainer.replaceChildren(...config.materials.map((entry) => renderRecord(entry, true)));
      finishingContainer.replaceChildren(...config.finishings.map((entry) => renderRecord(entry, false)));
      showEmpty(materialContainer, true);
      showEmpty(finishingContainer, false);
      updateKpis();
    }

    function readRecord(row) {
      const record = { id: row.dataset.recordId };
      all("[data-field]", row).forEach((input) => {
        const field = input.dataset.field;
        if (input.type === "number") record[field] = input.value === "" && LIMIT_FIELDS.includes(field) ? null : input.valueAsNumber;
        else record[field] = input.type === "checkbox" ? input.checked : input.value;
      });
      return record;
    }

    function getDraft() {
      return normalizeConfig({
        ...Object.fromEntries(numericGlobals.map((key) => [key, $(key).valueAsNumber])),
        currencySymbol: $("currencySymbol").value,
        allowedFormats: $("allowedFormats").value.split(/[,\s]+/).filter(Boolean),
        materials: all(".admin-record", materialContainer).map(readRecord),
        finishings: all(".admin-record", finishingContainer).map(readRecord)
      });
    }

    function addRecord(isMaterial) {
      const container = isMaterial ? materialContainer : finishingContainer;
      if (all(".admin-record", container).length >= 100) {
        adminError("A list can contain up to 100 entries.");
        return;
      }
      message(errorNode, "");
      const initial = isMaterial ? { name: "", description: "", gsm: 0, ratePerSqm: 0 } :
        { name: "", pricing: "flat", surcharge: 0, effect: "none" };
      const row = renderRecord({ id: newId(), active: true, ...initial }, isMaterial, true);
      container.append(row);
      showEmpty(container, isMaterial);
      updateKpis();
      row.querySelector('[data-field="name"]').focus();
    }

    setDraft(initialConfig);
    form.hidden = false;
    form.addEventListener("input", updateKpis);
    form.addEventListener("change", updateKpis);
    if (API_URL) {
      $("admin-token-field").hidden = false;
      $("save-description").textContent = "Saved settings apply to the live storefront.";
    }

    $("add-material").addEventListener("click", () => addRecord(true));
    $("add-finishing").addEventListener("click", () => addRecord(false));
    $("currencySymbol").addEventListener("input", () => all(".admin-record").forEach((row) => row.syncHeader()));
    $("close-toast").addEventListener("click", () => { $("toast").hidden = true; });

    let saving = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saving) return;
      const saveButton = $("save-config");
      message(errorNode, "");
      try {
        const config = getDraft();
        const token = $("admin-token").value.trim();
        if (API_URL && !token) {
          $("admin-token").focus();
          message(errorNode, "Enter the admin API token to save settings.");
          return;
        }
        saving = true;
        saveButton.disabled = true;
        saveButton.textContent = "Saving…";
        await saveConfig(config, token);
        showToast("Changes saved.", true);
      } catch (error) {
        adminError(error.message);
      } finally {
        saving = false;
        saveButton.disabled = false;
        saveButton.textContent = "Save changes";
      }
    });
    $("export-config").addEventListener("click", () => {
      try {
        const url = URL.createObjectURL(new Blob([JSON.stringify(getDraft(), null, 2)], { type: "application/json" }));
        const link = element("a");
        link.href = url;
        link.download = "printyard-config.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        message(errorNode, "");
        showToast("Configuration exported.");
      } catch (error) { adminError(error.message); }
    });
    $("import-config").addEventListener("change", async (event) => {
      const [file] = event.target.files;
      if (!file) return;
      try {
        if (file.size > 512 * 1024) throw new Error("Choose a configuration file under 512 KB.");
        setDraft(normalizeConfig(JSON.parse(await file.text())));
        message(errorNode, "");
        showToast("Configuration loaded. Save changes to apply.");
      } catch (error) { adminError("Import failed. " + error.message); }
      finally { event.target.value = ""; }
    });

    const resetDialog = $("reset-dialog");
    $("reset-config").addEventListener("click", () => {
      resetDialog.returnValue = "";
      resetDialog.showModal();
    });
    resetDialog.addEventListener("close", () => {
      if (resetDialog.returnValue !== "reset") return;
      setDraft(normalizeConfig(DEFAULTS));
      message(errorNode, "");
      showToast("Defaults loaded. Save changes to apply.");
    });
  }

  async function initialize() {
    all("[data-mode]").forEach((node) => { node.textContent = API_URL ? "Live storefront" : "Interactive demo"; });
    const config = await loadConfig();
    if (document.body.dataset.page === "customer") startCustomer(config);
    else startAdmin(config);
  }

  initialize().catch((error) => {
    message($("page-error"), "Could not load banner settings. " + error.message);
  });
})();
