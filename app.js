(function () {
  'use strict';

  const MAX_FILE_SIZE = 10 * 1024 * 1024;
  const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
  const modes = ['data', 'extract', 'hide'];
  const tabs = modes.map((mode) => document.getElementById(`tab-${mode}`));
  const forms = Object.fromEntries(modes.map((mode) => [mode, document.getElementById(`panel-${mode}`)]));
  const downloadUrls = new Map();
  const uploadDefaults = new Map();
  const canProcessFiles = availableApis();
  let busy = false;
  let capacityRequest = 0;

  function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} kB`;
    return `${(bytes / (1024 * 1024)).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} MB`;
  }

  function setStatus(form, message, isError = false) {
    const node = form.querySelector('.form-status');
    node.textContent = message;
    node.classList.toggle('is-error', isError);
  }

  function clearResult(form) {
    for (const url of downloadUrls.get(form) || []) URL.revokeObjectURL(url);
    downloadUrls.delete(form);
    const result = form.querySelector('.result');
    result.hidden = true;
    const list = result.querySelector('.result-list');
    if (list) list.replaceChildren();
    result.querySelectorAll('.download-link').forEach(link => {
      link.removeAttribute('href'); link.removeAttribute('download');
    });
  }

  function showResult(form, blob, name, detail) {
    clearResult(form);
    const url = URL.createObjectURL(blob);
    downloadUrls.set(form, [url]);
    const result = form.querySelector('.result'), link = result.querySelector('.download-link');
    link.href = url; link.download = name;
    const detailNode = result.querySelector('.result-detail');
    if (detailNode) detailNode.textContent = detail;
    result.hidden = false;
  }

  function showResults(form, entries) {
    clearResult(form);
    const urls = [];
    downloadUrls.set(form, urls);
    const result = form.querySelector('.result'), list = result.querySelector('.result-list');
    try {
      for (const entry of entries) {
        const url = URL.createObjectURL(entry.blob); urls.push(url);
        const row = document.createElement('li'), info = document.createElement('div');
        info.className = 'result-file';
        const name = document.createElement('strong'), detail = document.createElement('p'), link = document.createElement('a');
        name.textContent = entry.name; detail.textContent = entry.detail;
        info.append(name, detail); link.className = 'download-link'; link.href = url; link.download = entry.name; link.textContent = 'Скачать PNG ↓';
        row.append(info, link); list.append(row);
      }
      result.hidden = false;
    } catch (error) { clearResult(form); throw error; }
  }

  function choiceValue(id) {
    return Array.from(document.getElementById(id).querySelectorAll('input[type=radio]')).find(input => input.checked).value;
  }

  function syncSplitFields() {
    const mode = choiceValue('data-split-mode');
    document.getElementById('data-count-field').hidden = mode !== 'count';
    document.getElementById('data-size-field').hidden = mode !== 'size';
    document.getElementById('data-part-count').disabled = busy || mode !== 'count';
    document.getElementById('data-part-size').disabled = busy || mode !== 'size';
    document.getElementById('data-part-unit').disabled = busy || mode !== 'size';
  }

  function readSplitOptions() {
    const mode = choiceValue('data-split-mode');
    if (mode === 'size') return { mode, partSize: FileParts.parsePartSize(document.getElementById('data-part-size').value, document.getElementById('data-part-unit').value) };
    if (mode === 'count') {
      const value = document.getElementById('data-part-count').value.trim();
      return {mode, count: /^[0-9]+$/.test(value) ? Number(value) : NaN};
    }
    return {mode};
  }

  function updateSplitPreview() {
    syncSplitFields();
    const node = document.getElementById('data-split-summary');
    node.classList.toggle('is-error', false);
    try {
      const file = sourceInfo('data');
      if (!file) { node.textContent = 'Выберите файл или папку, чтобы увидеть расчёт частей.'; return; }
      if (file.size > FileParts.MAX_PART_SIZE) document.getElementById('packing-details').open = true;
      const options = readSplitOptions(), parts = FileParts.planParts(file.size, options);
      const min = Math.min(...parts.map(p=>p.length)), max = Math.max(...parts.map(p=>p.length));
      const size = min === max ? formatSize(max) : `${formatSize(min)}–${formatSize(max)}`;
      node.textContent = (folderSelected('data') ? `ZIP: ${formatSize(file.size)}. ` : '') + `Частей: ${parts.length}. Исходные данные в части: ${size}.` + (options.mode === 'size' ? ` Последняя часть: ${formatSize(parts[parts.length - 1].length)}.` : '') + ' Готовые PNG будут больше.';
    } catch (error) { node.classList.toggle('is-error', true); node.textContent = friendlyError(error, 'data'); }
  }

  async function createDataPngs(file, password, options) {
    const parts = FileParts.planParts(file.size, options), session = await VaultCore.createEncryptSession(password);
    const entries = [], width = Math.max(3, String(parts.length).length);
    const stem = restoredName(file.name).replace(/\.[^.]+$/, '') || 'file';
    for (const part of parts) {
      setStatus(forms.data, `Создаём PNG: часть ${part.index + 1} из ${parts.length}…`);
      const bytes = new Uint8Array(await file.slice(part.offset, part.offset + part.length).arrayBuffer());
      const packet = await session.encryptPart({name:file.name,type:file.type,index:part.index,count:parts.length,totalSize:file.size,offset:part.offset,bytes});
      const image = ImageCodec.encodeData(packet), blob = await pngBlob(image.width, image.height, image.pixels);
      const name = options.mode === 'single' ? pngName(restoredName(file.name)) : `${stem}.part-${String(part.index + 1).padStart(width,'0')}-of-${String(parts.length).padStart(width,'0')}.png`;
      entries.push({blob,name,detail:formatSize(blob.size)});
    }
    return entries;
  }

  function setBusy(value) {
    busy = value;
    document.querySelectorAll('input, button, select').forEach((control) => { control.disabled = value; });
    document.querySelectorAll('.primary-button').forEach((button) => {
      button.setAttribute('aria-busy', String(value));
    });
    syncSplitFields();
    syncSourceFields();
  }

  function activateMode(mode, focus = false) {
    if (busy) return;
    modes.forEach((candidate, index) => {
      const selected = candidate === mode;
      tabs[index].setAttribute('aria-selected', String(selected));
      tabs[index].tabIndex = selected ? 0 : -1;
      forms[candidate].hidden = !selected;
      if (!selected) {
        clearResult(forms[candidate]);
        setStatus(forms[candidate], '');
      }
    });
    if (focus) document.getElementById(`tab-${mode}`).focus();
  }

  function selectedFile(inputId, label) {
    const file = document.getElementById(inputId).files[0];
    if (!file) throw new Error(`Выберите ${label}.`);
    return file;
  }

  function folderSelected(mode) {
    return choiceValue(`${mode}-source-kind`) === 'folder';
  }

  function syncSourceFields() {
    for (const mode of ['hide', 'data']) {
      const folder = folderSelected(mode);
      document.getElementById(`${mode}-folder-option`).disabled = busy || !('webkitdirectory' in document.getElementById(`${mode}-folder`));
      for (const kind of ['file', 'folder']) {
        const active = folder === (kind === 'folder');
        document.getElementById(`${mode}-${kind}-field`).hidden = !active;
        const input = document.getElementById(`${mode}-${kind}`);
        input.disabled = busy || !active;
        input.required = active;
      }
    }
  }

  function sourceInfo(mode) {
    if (!folderSelected(mode)) return document.getElementById(`${mode}-file`).files[0];
    const files = document.getElementById(`${mode}-folder`).files;
    if (!files.length) return null;
    return DirectoryZip.plan(files, {maxSize: mode === 'hide' ? MAX_FILE_SIZE : FileParts.MAX_SOURCE_SIZE});
  }

  async function sourceFile(mode) {
    if (!folderSelected(mode)) return selectedFile(`${mode}-file`, 'файл');
    return DirectoryZip.create(document.getElementById(`${mode}-folder`).files, {
      maxSize: mode === 'hide' ? MAX_FILE_SIZE : FileParts.MAX_SOURCE_SIZE,
      onProgress: (index, count) => setStatus(forms[mode], `Упаковываем папку в ZIP: файл ${index} из ${count}…`)
    });
  }

  function passwordFor(mode) {
    const password = document.getElementById(`${mode}-password`).value;
    if (!password.trim()) throw new Error('Введите пароль. Он не может состоять только из пробелов.');
    return password;
  }

  function checkSourceSize(file) {
    if (file.size > MAX_FILE_SIZE) throw new Error('Файл слишком большой. Максимальный размер — 10 MB.');
  }

  function pngName(fileName, suffix = '') {
    const stem = fileName.replace(/\.[^.]+$/, '') || 'file';
    return `${stem}${suffix ? `-${suffix}` : ''}.png`;
  }

  function restoredName(name) {
    return name.split(/[\\/]/).pop() || 'восстановленный-файл';
  }

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      let settled = false;
      function finish(error) {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        if (error) reject(error);
        else resolve(image);
      }
      image.onload = () => finish();
      image.onerror = () => finish(new Error('Не удалось открыть изображение. Выберите исправный файл изображения.'));
      image.src = url;
    });
  }

  async function imagePixels(file, flatten) {
    const image = await loadImage(file);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height || width > 16384 || height > 16384 || width * height > 100000000) {
      throw new Error('Размеры изображения не поддерживаются. Выберите картинку меньшего размера.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Браузер не смог создать холст для изображения.');
    if (flatten) {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(image, 0, 0);
    try { return { width, height, pixels: context.getImageData(0, 0, width, height).data }; }
    finally { canvas.width = 1; canvas.height = 1; }
  }

  function pngBlob(width, height, pixels) {
    return new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas');
      const release = () => { canvas.width = 1; canvas.height = 1; };
      canvas.width = width; canvas.height = height;
      try {
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Браузер не смог создать PNG.');
        context.putImageData(new ImageData(pixels, width, height), 0, 0);
        canvas.toBlob(blob => {
          release();
          if (!blob || blob.type !== 'image/png') reject(new Error('Не удалось сохранить PNG. Попробуйте другой браузер или уменьшите размер части.'));
          else resolve(blob);
        }, 'image/png');
      } catch (error) { release(); reject(error); }
    });
  }

  async function assertPng(file) {
    const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (!PNG_SIGNATURE.every((byte, index) => signature[index] === byte)) {
      throw new Error('Выберите PNG, созданный этим приложением. JPEG и другие форматы не подходят.');
    }
  }

  function friendlyError(error, mode) {
    const message = error && error.message ? error.message : '';
    if (error && error.code === 'MISSING_PARTS') return `Не хватает частей: ${error.details.numbers.join(', ')}. Выберите полный набор PNG.`;
    if (error && error.code === 'DUPLICATE_PART') return `Часть ${error.details.number} выбрана повторно. Уберите её копию.`;
    if (/allocation|memory/i.test(message)) return 'Браузеру не хватило ресурсов. Уменьшите размер части или обрабатываемого файла и попробуйте снова.';
    if (message === 'Invalid image magic') return 'В этом PNG нет данных приложения. Выберите исходный PNG, полученный здесь.';
    if (message === 'Wrong password or corrupted file packet') return 'Неверный пароль или PNG повреждён. Проверьте пароль и загрузите исходный PNG.';
    if (/Malformed file packet|Unsupported file packet|Declared packet length|Image header exceeds capacity/.test(message)) return 'Данные в PNG повреждены или формат не поддерживается. Нужен исходный PNG без изменений.';
    if (/Packet exceeds cover capacity/.test(message)) return 'Изображение слишком маленькое для этого файла. Выберите носитель побольше.';
    if (/Packet exceeds image capacity|Invalid image dimensions/.test(message)) return 'Размер получившегося PNG не поддерживается. Попробуйте файл поменьше.';
    if (/File exceeds 10 MiB limit/.test(message)) return 'Файл слишком большой. Максимальный размер — 10 MB.';
    if (/Web Crypto is unavailable/.test(message)) return 'В этом браузере недоступен Web Crypto. Откройте страницу в современном браузере.';
    if (/File name or MIME type is too long/.test(message)) return 'Имя файла или его тип слишком длинные. Переименуйте файл и попробуйте снова.';
    if (message) return message;
    return mode === 'extract' ? 'Не удалось извлечь файл из PNG.' : 'Не удалось создать PNG. Попробуйте ещё раз.';
  }

  async function updateCoverCapacity() {
    const request = ++capacityRequest;
    const file = document.getElementById('hide-cover').files[0];
    const box = document.getElementById('capacity-box');
    const text = document.getElementById('capacity-text');
    box.classList.remove('is-error');
    if (!file) {
      text.textContent = 'Выберите изображение, чтобы узнать его вместимость.';
      return;
    }
    text.textContent = 'Проверяем размер изображения…';
    try {
      const source = sourceInfo('hide');
      const image = await imagePixels(file, true);
      if (request !== capacityRequest) return;
      const capacity = ImageCodec.coverCapacity(image.width, image.height);
      let message = `Размер: ${image.width} × ${image.height} пикселей. Доступно для зашифрованного пакета: ${formatSize(capacity)}.`;
      if (source) {
        checkSourceSize(source);
        const needed = VaultCore.estimatePacketLength(source.size, source.name, source.type);
        message += ` Вашему файлу нужно ${formatSize(needed)}.`;
        if (needed > capacity) {
          message += ' Выберите картинку большего размера.';
          box.classList.add('is-error');
        } else {
          message += ' Файл поместится.';
        }
      }
      text.textContent = message;
    } catch (error) {
      if (request !== capacityRequest) return;
      box.classList.add('is-error');
      text.textContent = friendlyError(error, 'hide');
    }
  }

  async function restorePngFiles(files, password) {
    if (files.length < 1 || files.length > FileParts.MAX_PART_COUNT) throw new Error('Выберите от 1 до 1000 PNG: полный набор частей или один старый PNG.');
    const session = VaultCore.createDecryptSession(password), parts = [];
    let version, receivedSize = 0;
    for (let index = 0; index < files.length; index++) {
      setStatus(forms.extract, `Открываем PNG: ${index + 1} из ${files.length}…`);
      await assertPng(files[index]);
      const image = await imagePixels(files[index], false), decoded = ImageCodec.decode(image.pixels, image.width, image.height);
      const part = await session.decryptPacket(decoded.packet);
      if (version && version !== part.version) throw new Error('Нельзя смешивать старые PNG и части нового набора.');
      version = part.version;
      if (version === 1) {
        if (files.length !== 1) throw new Error('Для старого формата выберите один PNG. Несколько самостоятельных файлов нельзя собрать в набор.');
        return {name:restoredName(part.name),type:part.type,blob:new Blob([part.bytes],{type:part.type || 'application/octet-stream'})};
      }
      FileParts.validatePart(part);
      receivedSize += part.length;
      if (receivedSize > part.totalSize) {
        // Check identity/duplicates first so the actionable error wins.
        FileParts.validateSet([...parts, part]);
        throw new Error('Объём данных частей превышает размер исходного файла.');
      }
      parts.push(part);
      try { FileParts.validateSet(parts); }
      catch (error) { if (error.code !== 'MISSING_PARTS') throw error; }
    }
    const ordered = FileParts.validateSet(parts), first = ordered[0];
    return {name:restoredName(first.name),type:first.type,blob:new Blob(ordered.map(part=>part.bytes),{type:first.type || 'application/octet-stream'})};
  }

  async function perform(mode) {
    const form = forms[mode];
    clearResult(form);
    try {
      if (mode === 'extract') {
        const files = Array.from(document.getElementById('extract-image').files), password = passwordFor(mode);
        const restored = await restorePngFiles(files, password);
        showResult(form, restored.blob, restored.name, `${restored.name} · ${formatSize(restored.blob.size)}`);
        form.querySelector('.download-link').click();
        setStatus(form, 'Файл успешно восстановлен. Скачивание начато. Если браузер его заблокировал, используйте ссылку ниже.');
        return;
      }

      if (mode === 'data') {
        const password = passwordFor(mode), options = readSplitOptions(), info = sourceInfo(mode);
        if (info) FileParts.planParts(info.size, options);
        const file = await sourceFile(mode);
        const entries = await createDataPngs(file, password, options);
        showResults(form, entries);
        form.querySelectorAll('.download-link').forEach(link => link.click());
        setStatus(form, `Готово PNG: ${entries.length}. Скачивание начато. Если браузер его заблокировал, используйте ссылки ниже.`);
        return;
      }

      const password = passwordFor(mode);
      const coverFile = selectedFile('hide-cover', 'изображение-носитель');
      const info = sourceInfo(mode);
      if (info) checkSourceSize(info);
      let cover;
      if (mode === 'hide') {
        setStatus(form, 'Открываем изображение и проверяем вместимость…');
        cover = await imagePixels(coverFile, true);
        if (!info) throw new Error(folderSelected(mode) ? 'Выберите папку с файлами.' : 'Выберите файл.');
        const required = VaultCore.estimatePacketLength(info.size, info.name, info.type);
        if (required > ImageCodec.coverCapacity(cover.width, cover.height)) {
          throw new Error('Изображение слишком маленькое для этого файла. Выберите носитель побольше.');
        }
      }
      const file = await sourceFile(mode);
      setStatus(form, 'Шифруем файл. Это может занять несколько секунд…');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const packet = await VaultCore.encryptFile({ name: file.name, type: file.type, bytes }, password);
      const output = mode === 'hide'
        ? { width: cover.width, height: cover.height, pixels: ImageCodec.encodeStego(packet, cover.pixels, cover.width, cover.height) }
        : ImageCodec.encodeData(packet);
      setStatus(form, 'Сохраняем PNG…');
      const blob = await pngBlob(output.width, output.height, output.pixels);
      showResult(form, blob, pngName(file.name, mode === 'hide' ? 'скрыто' : ''));
      setStatus(form, 'PNG готов. Скачайте картинку ниже.');
    } catch (error) {
      clearResult(form);
      setStatus(form, friendlyError(error, mode), true);
    }
  }

  function availableApis() {
    try {
      const canvas = document.createElement('canvas');
      return Boolean(globalThis.crypto && crypto.subtle && crypto.getRandomValues && globalThis.File &&
        File.prototype.arrayBuffer && globalThis.Blob && globalThis.Image && globalThis.ImageData &&
        globalThis.URL && URL.createObjectURL && URL.revokeObjectURL && canvas.getContext &&
        canvas.getContext('2d') && canvas.toBlob && globalThis.VaultCore && globalThis.ImageCodec && globalThis.FileParts && globalThis.DirectoryZip);
    } catch {
      return false;
    }
  }

  function shimmerStepMs() {
    return 1750 + Math.random() * 1875;
  }

  function smoothStep(value) {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
  }

  function setupTitleReveal() {
    const button = document.getElementById('title-reveal');
    if (!window.requestAnimationFrame) return;
    const copy = button.querySelector('.title-copy');
    const canvas = button.querySelector('canvas');
    const context = canvas.getContext('2d');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const pixels = [];
    const stepsPerColor = 64;
    let size, background, palette, frame, timer, shimmer;
    let progress = 0;
    let inView = false;

    function edgeDepth(column, row, columns, rows) {
      const x = Math.min(column, columns - 1 - column);
      const y = Math.min(row, rows - 1 - row);
      const radius = 3.5;
      if (x >= radius || y >= radius) return Math.min(x, y);
      return radius - Math.hypot(radius - x, radius - y);
    }

    function layoutPixels() {
      const bounds = copy.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      canvas.width = Math.round(bounds.width * scale);
      canvas.height = Math.round(bounds.height * scale);
      context.scale(scale, scale);
      const style = getComputedStyle(copy);
      size = parseFloat(style.lineHeight) / 8;
      background = style.getPropertyValue('--bg');
      const colors = [style.color, style.getPropertyValue('--accent'), style.getPropertyValue('--secondary')];
      // Cache the transitions between the three theme colors, including the wraparound.
      palette = colors.flatMap((color, index) => {
        const next = colors[(index + 1) % colors.length];
        return Array.from({length: stepsPerColor}, (_, step) => {
          const phase = step / stepsPerColor;
          const mix = smoothStep(phase) * 100;
          return {
            color: `color-mix(in srgb, ${color}, ${next} ${mix}%)`,
            // Fade each tile down between colors and back up at the next shade.
            intensity: .62 + .38 * Math.cos(2 * Math.PI * phase)
          };
        });
      });

      pixels.length = 0;
      const text = document.createRange();
      text.selectNodeContents(copy);
      const lines = Array.from(text.getClientRects());
      for (const [index, rect] of lines.entries()) {
        const first = index === 0;
        const rows = (first ? 9 : 8) + (index === lines.length - 1 ? 2 : 0);
        const columns = Math.round(rect.width / size) + 4;
        const left = rect.left - bounds.left + (rect.width - columns * size) / 2;
        const top = rect.top - bounds.top + rect.height / 2 - (first ? 5 : 4) * size;
        for (let column = 0; column < columns; column++) {
          for (let row = 0; row < rows; row++) {
            const depth = edgeDepth(column, row, columns, rows);
            if (Math.random() > .2 + depth * .35) continue;
            const x = left + column * size;
            const y = top + row * size;
            const strength = Math.min(1, .52 + depth * .24);
            const side = (size - 1) * (.5 + strength * .5);
            const inset = (size - 1 - side) / 2;
            const tile = new Path2D();
            if (tile.roundRect) tile.roundRect(x + inset, y + inset, side, side, side * .18);
            else tile.rect(x + inset, y + inset, side, side);
            pixels.push({
              x, y, tile,
              phase: Math.random() * palette.length,
              speed: stepsPerColor / shimmerStepMs(),
              opacity: (.42 + Math.random() * .26) * strength,
              start: Math.random() * .6
            });
          }
        }
      }
      paint(progress);
    }

    function paint(value) {
      if (progress !== value) {
        progress = value;
        copy.style.setProperty('--title-opacity', smoothStep(value));
      }
      if (!context) return;
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (value === 1) return;
      const time = reducedMotion.matches ? 0 : performance.now();
      for (const pixel of pixels) {
        const coverage = 1 - smoothStep((value - pixel.start) / .4);
        if (!coverage) continue;
        // Reveal the part of the glyph under each tile as that tile dissolves.
        if (value > 0) {
          context.fillStyle = background;
          context.globalAlpha = coverage;
          context.fillRect(pixel.x, pixel.y, size, size);
        }
        const shade = palette[Math.floor(pixel.phase + time * pixel.speed) % palette.length];
        context.fillStyle = shade.color;
        context.globalAlpha = pixel.opacity * shade.intensity * coverage;
        context.fill(pixel.tile);
      }
    }

    function syncShimmer() {
      clearInterval(shimmer);
      if (!inView || document.hidden || reducedMotion.matches) return;
      shimmer = setInterval(() => {
        if (progress === 0) paint(0);
      }, 50);
    }

    function clearPeek() {
      button.classList.remove('is-peeking');
    }

    function dissolve(show, immediate = false) {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      button.setAttribute('aria-pressed', String(show));
      const from = progress;
      const target = show ? 1 : 0;
      const start = performance.now();
      const duration = immediate || reducedMotion.matches ? 0 : 850 * Math.abs(target - from);
      if (!show) {
        clearPeek();
        returnIntroCards(duration);
      }
      function update() {
        const fraction = reducedMotion.matches || duration === 0
          ? 1 : Math.min(1, (performance.now() - start) / duration);
        paint(from + (target - from) * fraction);
        if (fraction < 1) frame = requestAnimationFrame(update);
        else if (show) timer = setTimeout(() => dissolve(false), 1000);
      }
      update();
    }

    if (context) {
      new ResizeObserver(layoutPixels).observe(copy);
      new IntersectionObserver(([entry]) => {
        inView = entry.isIntersecting;
        syncShimmer();
      }).observe(button);
      reducedMotion.addEventListener('change', syncShimmer);
    }
    button.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      button.style.setProperty('--peek-center', `${event.offsetX}px ${event.offsetY}px`);
      button.classList.add('is-peeking');
    });
    button.addEventListener('pointerleave', clearPeek);
    button.addEventListener('pointercancel', clearPeek);
    window.addEventListener('blur', clearPeek);
    window.addEventListener('scroll', clearPeek);
    button.addEventListener('click', () => {
      dissolve(button.getAttribute('aria-pressed') !== 'true');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) dissolve(false, true);
      syncShimmer();
    });
    if (!document.hidden) timer = setTimeout(() => dissolve(true), 350);
  }

  const swapButton = document.getElementById('swap-preview');
  const introCards = [];
  let initialSwap;

  function returnIntroCards(duration) {
    clearTimeout(initialSwap);
    for (const animation of introCards.splice(0)) {
      if (!duration || !animation.currentTime) {
        animation.cancel();
        continue;
      }
      // Match the title's closing time, even if it was closed early.
      animation.playbackRate = -animation.currentTime / duration;
      animation.play();
    }
  }

  function swapPreview(intro = false) {
    const preview = swapButton.parentElement;
    const file = preview.querySelector('.file-symbol');
    const png = preview.querySelector('.png-symbol');
    if (file.getAnimations().length) return;

    const distance = png.offsetLeft + png.offsetWidth / 2 - file.offsetLeft - file.offsetWidth / 2;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const [card, direction] of [[file, 1], [png, -1]]) {
      const end = {transform: `translateX(${direction * distance}px) rotate(${direction * 7}deg)`};
      if (reducedMotion) {
        card.animate([end, end], {duration: 500});
        continue;
      }

      // Opposite halves of an ellipse keep both cards clear of the arrows.
      const frames = Array.from({length: 17}, (_, i) => {
        const progress = i / 16;
        const angle = Math.PI * smoothStep(progress);
        const lift = Math.sin(angle);
        const x = direction * distance * (1 - Math.cos(angle)) / 2;
        const y = -direction * 42 * lift;
        const tilt = -direction * 7 * Math.cos(angle);
        return {
          transform: `translate(${x}px, ${y}px) rotate(${tilt}deg) scale(${1 - .34 * lift})`,
          offset: intro ? progress : .78 * progress
        };
      });
      if (intro) {
        introCards.push(card.animate(frames, {duration: 585, fill: 'forwards'}));
      } else {
        frames.push(end);
        card.animate(frames, {duration: 750, iterations: 2, direction: 'alternate'});
      }
    }
  }

  if (swapButton.animate) {
    initialSwap = setTimeout(() => {
      if (document.hidden || !swapButton.offsetWidth || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      swapPreview(true);
    }, 250);
  }
  swapButton.addEventListener('click', () => {
    clearTimeout(initialSwap);
    swapPreview();
  });

  const guide = document.getElementById('guide-dialog');
  document.getElementById('open-guide').addEventListener('click', () => guide.showModal());
  guide.querySelectorAll('.close-guide').forEach(button => button.addEventListener('click', () => guide.close()));
  guide.addEventListener('click', (event) => {
    if (event.target !== guide) return;
    const rect = guide.getBoundingClientRect();
    const outside = event.clientX < rect.left || event.clientX > rect.right
      || event.clientY < rect.top || event.clientY > rect.bottom;
    if (outside) guide.close();
  });

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', (event) => {
      if (busy) return;
      const mode = modes[index];
      activateMode(mode);
      if (event.detail > 0 && window.matchMedia('(max-width: 740px)').matches) {
        const heading = document.getElementById(`heading-${mode}`);
        heading.focus({preventScroll: true});
        const top = heading.getBoundingClientRect().top + window.scrollY - 18;
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({top, behavior: reducedMotion ? 'instant' : 'smooth'});
      }
    });
    tab.addEventListener('keydown', (event) => {
      const next = event.key === 'ArrowDown' || event.key === 'ArrowRight';
      const previous = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
      const step = Number(next) - Number(previous);
      if (step) {
        event.preventDefault();
        activateMode(modes[(index + step + modes.length) % modes.length], true);
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        activateMode(event.key === 'Home' ? modes[0] : modes[modes.length - 1], true);
      }
    });
  });

  document.querySelectorAll('.password-toggle').forEach((toggle) => {
    toggle.addEventListener('click', () => {
      const input = document.getElementById(toggle.getAttribute('aria-controls'));
      const showing = input.type === 'password';
      input.type = showing ? 'text' : 'password';
      toggle.textContent = showing ? 'Скрыть' : 'Показать';
      toggle.setAttribute('aria-label', showing ? 'Скрыть пароль' : 'Показать пароль');
      input.focus();
    });
  });

  function paintUpload(input) {
    const {zone, title, note, startTitle, startNote} = uploadDefaults.get(input);
    const picked = input.files.length > 0;
    zone.classList.toggle('picked', picked);
    title.textContent = picked ? 'Заменить выбранное' : startTitle;
    note.textContent = picked ? '' : startNote;
  }

  document.querySelectorAll('input[type=file]').forEach((input) => {
    const zone = input.closest('.dropzone');
    const title = zone.querySelector('.upload-title');
    const note = zone.querySelector('.upload-note');
    uploadDefaults.set(input, {zone, title, note, startTitle: title.textContent, startNote: note.textContent});
    const canDrop = () => !input.disabled && input.getAttribute('webkitdirectory') === null;
    zone.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (canDrop()) zone.classList.add('dragging');
    });
    zone.addEventListener('dragleave', (event) => {
      if (!zone.contains(event.relatedTarget)) zone.classList.remove('dragging');
    });
    zone.addEventListener('drop', (event) => {
      event.preventDefault();
      zone.classList.remove('dragging');
      if (!canDrop() || !event.dataTransfer.files.length) return;
      const files = event.dataTransfer.files;
      if (input.getAttribute('multiple') === null && files.length > 1) {
        setStatus(input.closest('form'), 'Выберите один файл. Для нескольких файлов используйте папку.', true);
        return;
      }
      input.files = files;
      input.dispatchEvent(new Event('change', {bubbles: true}));
    });

    input.addEventListener('change', () => {
      input.removeAttribute('aria-invalid');
      paintUpload(input);
      const form = input.closest('form');
      clearResult(form);
      setStatus(form, '');
      const info = document.getElementById(`${input.id}-info`);
      const file = input.files[0];
      if (input.id === 'data-folder' || input.id === 'hide-folder') {
        const mode = input.id.split('-')[0];
        try {
          const archive = sourceInfo(mode);
          info.textContent = archive ? `${archive.name} · файлов: ${input.files.length} · ZIP: ${formatSize(archive.size)}` : '';
        } catch (error) { info.textContent = ''; setStatus(form, friendlyError(error, mode), true); }
      } else info.textContent = input.id === 'extract-image' && input.files.length > 0
        ? `Выбрано PNG: ${input.files.length} · ${formatSize(Array.from(input.files).reduce((sum,item)=>sum+item.size,0))}`
        : file ? `${file.name} · ${formatSize(file.size)}` : '';
      if (input.id === 'data-file' || input.id === 'data-folder') updateSplitPreview();
      if (input.id === 'hide-file' || input.id === 'hide-folder' || input.id === 'hide-cover') updateCoverCapacity();
    });
  });
  document.querySelectorAll('input[type=password]').forEach((input) => {
    input.addEventListener('input', () => {
      input.removeAttribute('aria-invalid');
      clearResult(input.closest('form'));
      setStatus(input.closest('form'), '');
    });
  });
  document.getElementById('data-split-mode').querySelectorAll('input[type=radio]').forEach(input => {
    input.addEventListener('change', () => {
      if (busy || !input.checked) return;
      clearResult(forms.data); setStatus(forms.data, ''); updateSplitPreview();
    });
  });
  ['data-part-count','data-part-size','data-part-unit'].forEach(id => {
    const input = document.getElementById(id);
    const event = input.tagName === 'SELECT' ? 'change' : 'input';
    input.addEventListener(event, () => { clearResult(forms.data); setStatus(forms.data, ''); updateSplitPreview(); });
  });
  for (const mode of ['hide', 'data']) {
    const folderInput = document.getElementById(`${mode}-folder`);
    const folderOption = document.getElementById(`${mode}-folder-option`);
    if (!('webkitdirectory' in folderInput)) {
      folderOption.disabled = true;
      document.getElementById(`${mode}-source-hint`).hidden = false;
    }
    document.getElementById(`${mode}-source-kind`).querySelectorAll('input[type=radio]').forEach(input => input.addEventListener('change', () => {
      if (busy || !input.checked) return;
      clearResult(forms[mode]);
      setStatus(forms[mode], '');
      for (const kind of ['file', 'folder']) {
        const input = document.getElementById(`${mode}-${kind}`);
        input.value = '';
        input.removeAttribute('aria-invalid');
        paintUpload(input);
        document.getElementById(`${input.id}-info`).textContent = '';
      }
      syncSourceFields();
      if (mode === 'data') updateSplitPreview();
      else updateCoverCapacity();
    }));
  }
  syncSourceFields();
  updateSplitPreview();
  const missingFileMessage = {
    'hide-file': 'Выберите файл.',
    'hide-folder': 'Выберите папку с файлами.',
    'hide-cover': 'Выберите картинку-обложку.',
    'data-file': 'Выберите файл.',
    'data-folder': 'Выберите папку с файлами.',
    'extract-image': 'Выберите PNG с зашифрованным файлом.'
  };

  modes.forEach((mode) => forms[mode].addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !canProcessFiles) return;
    const form = forms[mode];
    const missingFile = Array.from(form.querySelectorAll('input[type=file]'))
      .find(input => !input.disabled && input.files.length === 0);
    const password = document.getElementById(`${mode}-password`);
    const missing = missingFile || (!password.value.trim() ? password : null);
    if (missing) {
      clearResult(form);
      const message = missingFile ? missingFileMessage[missing.id]
        : mode === 'extract' ? 'Введите пароль от файла.' : 'Придумайте пароль для защиты файла.';
      setStatus(form, message, true);
      missing.setAttribute('aria-invalid', 'true');
      missing.focus();
      return;
    }
    setBusy(true);
    try { await perform(mode); }
    finally { setBusy(false); }
  }));

  if (!canProcessFiles) {
    for (const form of Object.values(forms)) {
      form.querySelectorAll('input, button, select').forEach((control) => { control.disabled = true; });
    }
    document.getElementById('capability-notice').hidden = false;
  }
  window.addEventListener('beforeunload', () => downloadUrls.forEach(urls => urls.forEach(url => URL.revokeObjectURL(url))));

  for (const tile of document.querySelectorAll('.pixel-grid i')) {
    const duration = 3 * shimmerStepMs();
    tile.style.animationDuration = `${duration}ms`;
    tile.style.animationDelay = `${-Math.random() * duration}ms`;
  }
  setupTitleReveal();
})();
