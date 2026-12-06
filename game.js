'use strict';

// ==================== КОНСТАНТЫ И НАСТРОЙКИ ИГРЫ ====================
const BOARD_SIZE = 7;
const TOTAL_CELLS = BOARD_SIZE * BOARD_SIZE;
const NUT_NAMES = ['Грецкий орех', 'Фундук', 'Миндаль', 'Фисташка', 'Каштан'];
const LEVELS = [
  { moves: 24, snow: 8, drifts: 0 },
  { moves: 28, snow: 12, drifts: 3 },
  { moves: 32, snow: 14, drifts: 5 },
];
const SNOWFLAKE_RAYS = [[0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];
const KING_THROW_TURNS = [3, 6, 9];
const SNOWFALL_INTERVAL = 40000;
const MAX_WEATHER_SNOW = 20;
const MATCH_DURATION = 250;
const REDUCED_MATCH_DURATION = 165;
const SNOWFALL_DURATION = 620;
const SETTINGS_KEY = 'snowy-nuts-settings';

// ==================== СОСТОЯНИЕ И ПЕРЕМЕННЫЕ ====================
const game = {
  cells: [],
  snow: [],
  moves: 0,
  stage: 0,
  active: false,
  busy: false,
  selected: null,
  runId: 0,
};

let audioCtx = null;
let effectsGain = null;
let snowfallTimer = null;
let dragState = null;
let ignoreNextClick = false;
let cheatKeys = '';

// ==================== ЭЛЕМЕНТЫ DOM И ПАУЗЫ ====================
function getEl(id) {
  return document.getElementById(id);
}

const boardEl = getEl('board');
const effectsEl = getEl('effects');
const snowballEl = getEl('snowball');
const mouseKingEl = getEl('mouse-king');
const kingSprite = getEl('king-sprite');
const kingHealth = getEl('king-health');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const settingsDialog = getEl('settings-dialog');
const soundBtn = getEl('sound');
const musicVolume = getEl('music-volume');
const effectsVolume = getEl('effects-volume');
const motionToggle = getEl('reduce-motion');
const overlayEl = getEl('overlay');
const chompEl = getEl('chomp');
const musicEl = getEl('music');

chompEl.parentElement.style.setProperty('--match-duration', MATCH_DURATION + 'ms');
chompEl.parentElement.style.setProperty('--reduced-match-duration', REDUCED_MATCH_DURATION + 'ms');

function wait(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

// ==================== НАСТРОЙКИ И LOCALSTORAGE ====================
function loadSettings() {
  const defaults = { music: 30, effects: 100, muted: false, reduceMotion: null };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const saved = JSON.parse(raw);
    if (!saved) return defaults;

    const validMusic = Number.isInteger(saved.music) && saved.music >= 0 && saved.music <= 100;
    const validEffects = Number.isInteger(saved.effects) && saved.effects >= 0 && saved.effects <= 100;

    return {
      music: validMusic ? saved.music : defaults.music,
      effects: validEffects ? saved.effects : defaults.effects,
      muted: saved.muted === true,
      reduceMotion: typeof saved.reduceMotion === 'boolean' ? saved.reduceMotion : null,
    };
  } catch (err) {
    return defaults;
  }
}

const settings = loadSettings();

function reduceAnimations() {
  return settings.reduceMotion === true;
}

function applySettings() {
  const noAnim = reduceAnimations();
  musicEl.volume = settings.music / 100;

  if (effectsGain) {
    effectsGain.gain.value = settings.muted ? 0 : settings.effects / 100;
  }
  if (settings.muted) {
    musicEl.pause();
  }

  soundBtn.textContent = settings.muted ? 'Звук выключен' : 'Звук включён';
  soundBtn.setAttribute('aria-pressed', String(!settings.muted));
  musicVolume.value = settings.music;
  effectsVolume.value = settings.effects;
  getEl('music-volume-value').value = settings.music + '%';
  getEl('effects-volume-value').value = settings.effects + '%';
  motionToggle.checked = noAnim;
  document.documentElement.classList.toggle('reduce-motion', noAnim);
}

function saveSettings() {
  applySettings();
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (err) {
    // Если localStorage заблокирован, настройки всё равно работают в рамках сессии
  }
}

// ==================== ЛОГИКА ПОЛЯ, РЯДОВ И СНЕГА ====================
function getRandomNut() {
  return Math.floor(Math.random() * NUT_NAMES.length);
}

function swapCells(cells, a, b) {
  const temp = cells[a];
  cells[a] = cells[b];
  cells[b] = temp;
}

function areAdjacent(a, b) {
  const rowA = Math.floor(a / BOARD_SIZE);
  const colA = a % BOARD_SIZE;
  const rowB = Math.floor(b / BOARD_SIZE);
  const colB = b % BOARD_SIZE;
  return Math.abs(rowA - rowB) + Math.abs(colA - colB) === 1;
}

// Обычные орехи идут 0..4, суперорехи — 5..9
function nutKind(nut) {
  return nut % NUT_NAMES.length;
}

function isSuperNut(nut) {
  return nut >= NUT_NAMES.length;
}

function findMatches(cells, longMatches) {
  if (!longMatches) {
    longMatches = [];
  }
  const matched = {};

  // Проверяем строки и столбцы
  for (let line = 0; line < BOARD_SIZE; line++) {
    for (let dir = 0; dir < 2; dir++) {
      const isVertical = dir === 1;
      let start = 0;

      for (let end = 1; end <= BOARD_SIZE; end++) {
        const currIndex = isVertical ? end * BOARD_SIZE + line : line * BOARD_SIZE + end;
        const startIndex = isVertical ? start * BOARD_SIZE + line : line * BOARD_SIZE + start;
        const isSame = end < BOARD_SIZE && nutKind(cells[currIndex]) === nutKind(cells[startIndex]);
        if (isSame) {
          continue;
        }

        const len = end - start;
        if (len >= 4) {
          const lineCells = [];
          for (let i = 0; i < len; i++) {
            const idx = isVertical ? (start + i) * BOARD_SIZE + line : line * BOARD_SIZE + (start + i);
            lineCells.push(idx);
          }
          longMatches.push(lineCells);
        }

        if (len >= 3) {
          for (let i = start; i < end; i++) {
            const idx = isVertical ? i * BOARD_SIZE + line : line * BOARD_SIZE + i;
            matched[idx] = true;
          }
        }
        start = end;
      }
    }
  }

  return matched;
}

function hasAnyMatch(matchedObj) {
  return Object.keys(matchedObj).length > 0;
}

function findLegalMove(cells, snow) {
  for (let a = 0; a < cells.length; a++) {
    const neighbors = [a + 1, a + BOARD_SIZE];
    for (let j = 0; j < neighbors.length; j++) {
      const b = neighbors[j];
      if (b >= cells.length || !areAdjacent(a, b)) {
        continue;
      }
      if (snow[a] || snow[b]) {
        continue;
      }
      if (isSuperNut(cells[a]) || isSuperNut(cells[b])) {
        return [a, b];
      }
      if (cells[a] === cells[b]) {
        continue;
      }

      swapCells(cells, a, b);
      const matched = findMatches(cells);
      swapCells(cells, a, b);

      if (matched[a] || matched[b]) {
        return [a, b];
      }
    }
  }
  return null;
}

function createFreshBoard(snow) {
  // Пересобираем поле, пока не будет готовых рядов и останется хотя бы один ход
  while (true) {
    const cells = [];
    for (let i = 0; i < TOTAL_CELLS; i++) {
      const col = i % BOARD_SIZE;
      const allowedNuts = [];

      for (let nut = 0; nut < NUT_NAMES.length; nut++) {
        const matchesLeft = col >= 2 && cells[i - 1] === nut && cells[i - 2] === nut;
        const matchesUp = i >= BOARD_SIZE * 2 && cells[i - BOARD_SIZE] === nut && cells[i - BOARD_SIZE * 2] === nut;
        if (!matchesLeft && !matchesUp) {
          allowedNuts.push(nut);
        }
      }

      const randIdx = Math.floor(Math.random() * allowedNuts.length);
      cells.push(allowedNuts[randIdx]);
    }

    if (findLegalMove(cells, snow)) {
      return cells;
    }
  }
}

function refillBoard(cells, snow, matched, upgrades) {
  for (const key in matched) {
    if (!matched[key]) continue;
    const i = Number(key);

    if (snow[i] > 0) {
      snow[i]--;
    }

    if (upgrades[i]) {
      cells[i] += NUT_NAMES.length;
    } else if (!snow[i]) {
      cells[i] = null;
    } else if (isSuperNut(cells[i])) {
      cells[i] = nutKind(cells[i]);
    }
  }

  // Заснеженные орехи остаются на месте и делят столбец на куски
  for (let col = 0; col < BOARD_SIZE; col++) {
    let targetRow = BOARD_SIZE - 1;
    for (let row = BOARD_SIZE - 1; row >= 0; row--) {
      const i = row * BOARD_SIZE + col;
      if (snow[i] > 0) {
        while (targetRow > row) {
          cells[targetRow * BOARD_SIZE + col] = getRandomNut();
          targetRow--;
        }
        targetRow = row - 1;
      } else if (cells[i] !== null) {
        cells[targetRow * BOARD_SIZE + col] = cells[i];
        targetRow--;
      }
    }
    while (targetRow >= 0) {
      cells[targetRow * BOARD_SIZE + col] = getRandomNut();
      targetRow--;
    }
  }
}

function expandSnowflakeHits(matched, cells) {
  const bursts = [];
  const checked = {};
  let foundNew = true;

  // Если луч задел другой суперорех — взрываем и его
  while (foundNew) {
    foundNew = false;
    const keys = Object.keys(matched);
    for (let k = 0; k < keys.length; k++) {
      const i = Number(keys[k]);
      if (!matched[i] || checked[i]) continue;
      checked[i] = true;

      if (!isSuperNut(cells[i])) continue;
      bursts.push(i);
      foundNew = true;

      const row = Math.floor(i / BOARD_SIZE);
      const col = i % BOARD_SIZE;

      for (let r = 0; r < SNOWFLAKE_RAYS.length; r++) {
        const dy = SNOWFLAKE_RAYS[r][0];
        const dx = SNOWFLAKE_RAYS[r][1];
        let y = row + dy;
        let x = col + dx;
        while (y >= 0 && y < BOARD_SIZE && x >= 0 && x < BOARD_SIZE) {
          matched[y * BOARD_SIZE + x] = true;
          y += dy;
          x += dx;
        }
      }
    }
  }

  return bursts;
}

function chooseRandomCell(candidates) {
  const index = Math.floor(Math.random() * candidates.length);
  return candidates.splice(index, 1)[0];
}

function createSnowCover(level) {
  const snow = [];
  const candidates = [];
  for (let i = 0; i < TOTAL_CELLS; i++) {
    snow.push(0);
    candidates.push(i);
  }

  for (let i = 0; i < level.snow; i++) {
    const cellIdx = chooseRandomCell(candidates);
    snow[cellIdx] = i < level.drifts ? 2 : 1;
  }
  return snow;
}

// ==================== ЗВУКОВЫЕ ЭФФЕКТЫ И МУЗЫКА ====================
function playTone(frequency, duration, volume, offset, type) {
  if (!offset) offset = 0;
  if (!type) type = 'sine';
  if (!effectsGain || settings.muted || settings.effects === 0) return;

  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  const startTime = audioCtx.currentTime + offset;

  osc.type = type;
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(volume, startTime);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

  osc.connect(gain);
  gain.connect(effectsGain);
  osc.start(startTime);
  osc.stop(startTime + duration);
}

function startAudio() {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (settings.muted) return;

  if (!audioCtx && Context) {
    audioCtx = new Context();
    effectsGain = audioCtx.createGain();
    effectsGain.gain.value = settings.effects / 100;
    effectsGain.connect(audioCtx.destination);
  }
  if (audioCtx) {
    audioCtx.resume().catch(function () {});
  }

  // Если mp3-файла пока нет, просто не мешаем игре идти дальше
  musicEl.play().catch(function () {});
}

// ==================== ПОЛЕ, СВАЙПЫ И ОТРИСОВКА ИНТЕРФЕЙСА ====================
const cellButtons = [];

for (let i = 0; i < TOTAL_CELLS; i++) {
  const button = document.createElement('button');
  button.className = 'cell';

  button.addEventListener('click', function (event) {
    const isDragClick = ignoreNextClick && event.detail > 0;
    if (!isDragClick) {
      handleCellClick(i);
    }
    ignoreNextClick = false;
  });

  button.addEventListener('pointerdown', function (event) {
    if (!event.isPrimary || event.button !== 0 || !game.active || game.busy) return;
    ignoreNextClick = false;
    dragState = {
      index: i,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    button.setPointerCapture(event.pointerId);
  });

  button.addEventListener('pointercancel', function (event) {
    if (dragState && dragState.pointerId === event.pointerId) {
      dragState = null;
    }
  });

  button.addEventListener('pointerup', function (event) {
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    const startIndex = dragState.index;
    const startX = dragState.startX;
    const startY = dragState.startY;
    dragState = null;

    const dx = event.clientX - startX;
    const dy = event.clientY - startY;

    // Небольшой сдвиг считаем обычным кликом
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 12) return;

    ignoreNextClick = true;
    const offset = Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : BOARD_SIZE * Math.sign(dy);
    const targetIndex = startIndex + offset;

    if (!game.active || game.busy) return;
    if (targetIndex < 0 || targetIndex >= cellButtons.length || !areAdjacent(startIndex, targetIndex)) return;

    game.selected = null;
    if (game.snow[startIndex] || game.snow[targetIndex]) {
      handleCellClick(game.snow[startIndex] ? startIndex : targetIndex);
      renderBoard();
      return;
    }
    game.selected = startIndex;
    handleCellClick(targetIndex);
  });

  const img = document.createElement('img');
  img.alt = '';
  button.appendChild(img);
  boardEl.appendChild(button);
  cellButtons.push(button);
}

function countSnowCells(snowArr) {
  let total = 0;
  for (let i = 0; i < snowArr.length; i++) {
    if (snowArr[i]) total++;
  }
  return total;
}

function countSnowLayers(snowArr) {
  let total = 0;
  for (let i = 0; i < snowArr.length; i++) {
    total += snowArr[i];
  }
  return total;
}

function updateKingHealth(snow) {
  const layers = countSnowLayers(snow);
  if (layers > kingHealth.max) {
    kingHealth.max = layers;
  }
  kingHealth.value = layers;
  getEl('king-health-count').textContent = layers + '/' + kingHealth.max;
}

function renderBoard(matched) {
  if (!matched) matched = {};

  for (let i = 0; i < cellButtons.length; i++) {
    const button = cellButtons[i];
    const nut = game.cells[i];
    const kind = nutKind(nut);
    const snowDepth = game.snow[i];

    button.classList.toggle('snowy', snowDepth > 0);
    button.classList.toggle('drift', snowDepth > 1);
    button.classList.toggle('super', isSuperNut(nut));
    button.classList.toggle('selected', i === game.selected);
    button.classList.toggle('matched', Boolean(matched[i]));

    const img = button.firstElementChild;
    const assetPath = 'assets/nut-' + (kind + 1);
    if (img.dataset.asset !== assetPath) {
      img.dataset.asset = assetPath;
      img.onerror = function () {
        img.onerror = null;
        img.src = assetPath + '.svg';
      };
      img.src = assetPath + '.png';
    }

    const snowText = snowDepth ? ', слоёв снега: ' + snowDepth : '';
    const superText = isSuperNut(nut) ? 'Суперорех. ' : '';
    button.setAttribute('aria-label', superText + NUT_NAMES[kind] + snowText);
    button.setAttribute('aria-pressed', String(i === game.selected));
    button.tabIndex = game.active ? 0 : -1;
  }

  getEl('level').textContent = game.stage + 1;
  getEl('moves').textContent = game.moves;
  getEl('snow').textContent = countSnowCells(game.snow);

  if (!mouseKingEl.hidden && game.snow.length > 0) {
    updateKingHealth(game.snow);
  }
}

function showModal(title, message, buttonLabel, nextStage) {
  game.active = false;
  musicEl.pause();
  clearTimeout(snowfallTimer);
  mouseKingEl.classList.remove('entering');
  overlayEl.hidden = false;
  getEl('title').textContent = title;
  getEl('message').textContent = message;

  const actionBtn = getEl('action');
  actionBtn.textContent = buttonLabel;
  actionBtn.onclick = function () {
    startAudio();
    setupLevel(nextStage);
  };

  renderBoard();
  actionBtn.focus();
}

// ==================== ЭФФЕКТЫ, СНЕГОПАД И БРОСОК СНЕЖКА ====================
function boardPosition(index) {
  return {
    x: ((index % BOARD_SIZE) + 0.5) * 100 / BOARD_SIZE,
    y: (Math.floor(index / BOARD_SIZE) + 0.5) * 100 / BOARD_SIZE,
  };
}

function showSnowflake(index) {
  if (reduceAnimations()) return;
  const pos = boardPosition(index);
  const flake = document.createElement('span');
  flake.className = 'snowflake-burst';
  flake.textContent = '❄';
  flake.style.left = pos.x + '%';
  flake.style.top = pos.y + '%';
  effectsEl.appendChild(flake);
}

function showSnowfall() {
  if (reduceAnimations()) return;
  effectsEl.style.setProperty('--snow-travel', (effectsEl.clientHeight + 10) + 'px');
  const flakes = document.createDocumentFragment();

  for (let i = 0; i < 28; i++) {
    const flake = document.createElement('span');
    flake.className = 'falling-snow';
    flake.style.left = (Math.random() * 100) + '%';
    flake.style.animationDelay = (Math.random() * 140) + 'ms';
    flake.style.setProperty('--size', (3 + Math.random() * 5) + 'px');
    flakes.appendChild(flake);
  }

  effectsEl.appendChild(flakes);
}

function clearEffects() {
  effectsEl.innerHTML = '';
}

function scheduleSnowfall(currentRun, delay) {
  if (delay === undefined) delay = SNOWFALL_INTERVAL;

  snowfallTimer = setTimeout(async function () {
    if (!game.active || game.runId !== currentRun) return;
    if (game.busy || dragState || settingsDialog.open) {
      scheduleSnowfall(currentRun, 250);
      return;
    }

    const legalMove = findLegalMove(game.cells, game.snow) || [];
    const candidates = [];
    for (let i = 0; i < game.snow.length; i++) {
      const hasSnow = game.snow[i] > 0;
      const inMove = legalMove.indexOf(i) !== -1;
      if (!hasSnow && !inMove) {
        candidates.push(i);
      }
    }

    let target = null;
    if (countSnowCells(game.snow) < MAX_WEATHER_SNOW && candidates.length > 0) {
      target = chooseRandomCell(candidates);
    }

    game.busy = true;
    if (!reduceAnimations()) {
      getEl('status').textContent = 'Снова пошёл снег…';
      showSnowfall();
      await wait(SNOWFALL_DURATION);
      if (game.runId !== currentRun || !game.active) return;
      clearEffects();
    }

    if (target !== null) {
      game.snow[target] = 1;
      if (game.selected === target) {
        game.selected = null;
      }
    }

    getEl('status').textContent = target === null
      ? 'Снегопад закончился.'
      : 'Снегопад укрыл ещё один орех.';
    game.busy = false;
    renderBoard();
    scheduleSnowfall(currentRun);
  }, delay);
}

async function throwSnowball(currentRun) {
  const candidates = [];
  for (let i = 0; i < game.snow.length; i++) {
    if (!game.snow[i]) {
      candidates.push(i);
    }
  }
  if (candidates.length === 0) return;

  const target = chooseRandomCell(candidates);
  getEl('status').textContent = 'Мышиный король бросает снежок!';

  if (!reduceAnimations()) {
    const kingRect = kingSprite.getBoundingClientRect();
    const cellRect = cellButtons[target].getBoundingClientRect();
    const targetX = cellRect.left + cellRect.width / 2;
    const targetY = cellRect.top + cellRect.height / 2;
    const direction = targetX < kingRect.left + kingRect.width / 2 ? -1 : 1;
    const x = kingRect.left + kingRect.width * (0.5 + direction * 0.25);
    const y = kingRect.top + kingRect.height * 0.53;
    const dx = targetX - x;
    const dy = targetY - y;

    kingSprite.animate([
      { transform: 'none' },
      { transform: 'translateY(-7px) rotate(' + (-direction * 17) + 'deg)' },
    ], { duration: 130, easing: 'ease-out' });
    await wait(130);
    if (game.runId !== currentRun) return;

    kingSprite.animate([
      { transform: 'translate(' + (direction * 5) + 'px, 5px) rotate(' + (direction * 17) + 'deg)' },
      { transform: 'none' },
    ], { duration: 210, easing: 'ease-out' });

    snowballEl.style.left = x + 'px';
    snowballEl.style.top = y + 'px';
    snowballEl.hidden = false;
    const flight = snowballEl.animate([
      { transform: 'translate(-50%, -50%) scale(.65)' },
      { transform: 'translate(calc(-50% + ' + (dx / 2) + 'px), calc(-50% + ' + (dy / 2 - 38) + 'px)) rotate(90deg)' },
      { transform: 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px)) scale(.75)' },
    ], { duration: 320, easing: 'ease-in' });

    await flight.finished.catch(function () {});
    if (game.runId !== currentRun) return;
    snowballEl.hidden = true;
  }

  game.snow[target] = 1;
  getEl('status').textContent = 'Снежок Мышиного короля укрыл ещё один орех.';
  showSnowflake(target);
  renderBoard();
  if (!reduceAnimations()) {
    await wait(180);
  }
  if (game.runId === currentRun) {
    clearEffects();
  }
}

// ==================== УРОВНИ И ИГРОВОЙ ЦИКЛ ====================
async function setupLevel(stageIndex, showIntro) {
  if (showIntro === undefined) showIntro = true;

  game.runId++;
  const currentRun = game.runId;
  clearTimeout(snowfallTimer);

  game.stage = stageIndex;
  dragState = null;
  ignoreNextClick = false;
  clearEffects();
  snowballEl.hidden = true;

  const snowballAnims = snowballEl.getAnimations();
  for (let i = 0; i < snowballAnims.length; i++) {
    snowballAnims[i].cancel();
  }
  const kingAnims = kingSprite.getAnimations();
  for (let i = 0; i < kingAnims.length; i++) {
    kingAnims[i].cancel();
  }

  const isFinalStage = stageIndex === LEVELS.length - 1;
  mouseKingEl.hidden = !isFinalStage;
  mouseKingEl.classList.toggle('entering', isFinalStage);

  const level = LEVELS[stageIndex];
  const snow = createSnowCover(level);
  if (isFinalStage) {
    kingHealth.max = 1;
    updateKingHealth(snow);
  }

  game.moves = level.moves;
  game.snow = [];
  game.cells = createFreshBoard(snow);
  game.active = true;
  game.busy = true;
  game.selected = null;
  overlayEl.hidden = true;
  chompEl.classList.remove('show');

  if (showIntro && !reduceAnimations()) {
    getEl('status').textContent = 'Начинается снегопад…';
    renderBoard();
    showSnowfall();
    await wait(SNOWFALL_DURATION);
    if (game.runId !== currentRun) return;
    clearEffects();
  }

  game.snow = snow;
  game.busy = false;
  getEl('status').textContent = isFinalStage
    ? 'Снимай слои снега, чтобы уменьшить здоровье Короля.'
    : 'Собирай ряды через заснеженные орехи, чтобы убрать снег.';
  renderBoard();

  if (showIntro) {
    scheduleSnowfall(currentRun);
  }
}

async function handleCellClick(index) {
  if (!game.active || game.busy) return;

  if (game.snow[index] > 0) {
    getEl('status').textContent = 'Этот орех под снегом. Собери ряд через него, двигая соседние.';
    return;
  }

  if (game.selected === null || game.selected === index || !areAdjacent(game.selected, index)) {
    game.selected = game.selected === index ? null : index;
    renderBoard();
    return;
  }

  game.busy = true;
  const currentRun = game.runId;
  const firstIndex = game.selected;
  game.selected = null;

  swapCells(game.cells, firstIndex, index);
  let longMatches = [];
  let matched = findMatches(game.cells, longMatches);
  let hasNutMatch = hasAnyMatch(matched);

  if (isSuperNut(game.cells[firstIndex])) matched[firstIndex] = true;
  if (isSuperNut(game.cells[index])) matched[index] = true;

  if (!hasAnyMatch(matched)) {
    renderBoard();
    getEl('status').textContent = 'Нужны хотя бы три одинаковых ореха в ряду.';
    await wait(reduceAnimations() ? 80 : 135);
    if (game.runId !== currentRun) return;
    swapCells(game.cells, firstIndex, index);
  } else {
    game.moves--;
    let streak = 0;

    while (hasAnyMatch(matched)) {
      const matchCells = hasNutMatch ? Object.keys(matched) : [];
      const bursts = expandSnowflakeHits(matched, game.cells);
      const upgrades = {};

      for (let m = 0; m < longMatches.length; m++) {
        const line = longMatches[m];
        let skipLine = false;
        for (let k = 0; k < line.length; k++) {
          const cellIdx = line[k];
          if (isSuperNut(game.cells[cellIdx]) || upgrades[cellIdx]) {
            skipLine = true;
            break;
          }
        }
        if (skipLine) continue;

        let target = null;
        const priority = [index, firstIndex].concat(line);
        for (let p = 0; p < priority.length; p++) {
          const cand = priority[p];
          if (line.indexOf(cand) !== -1 && game.snow[cand] <= 1) {
            target = cand;
            break;
          }
        }
        upgrades[target !== null ? target : line[0]] = true;
      }

      if (hasNutMatch) {
        const center = Number(matchCells[Math.floor(matchCells.length / 2)]);
        const position = boardPosition(center);
        chompEl.style.setProperty('--x', position.x + '%');
        chompEl.style.setProperty('--y', position.y + '%');
        chompEl.classList.add('show');
      }

      if (bursts.length > 0) {
        for (let b = 0; b < bursts.length; b++) {
          showSnowflake(bursts[b]);
        }
        playTone(620, 0.24, 0.075, 0, 'triangle');
        playTone(925, 0.24, 0.055, 0.065);
      }

      streak++;
      let message = streak > 1 ? 'Цепочка ×' + streak : 'Хрум!';
      if (Object.keys(upgrades).length > 0) {
        message = 'Суперорех! Поменяй его местами с соседним.';
      }
      if (bursts.length > 0) {
        message = 'Взрыв снежинки!';
      }
      getEl('status').textContent = message;

      playTone(190, 0.12, 0.085, 0, 'triangle');
      playTone(112, 0.13, 0.06, 0.07, 'triangle');

      renderBoard(matched);
      await wait(reduceAnimations() ? REDUCED_MATCH_DURATION : MATCH_DURATION);
      if (game.runId !== currentRun) return;

      chompEl.classList.remove('show');
      clearEffects();
      refillBoard(game.cells, game.snow, matched, upgrades);

      longMatches = [];
      matched = findMatches(game.cells, longMatches);
      hasNutMatch = hasAnyMatch(matched);
      renderBoard();

      if (hasNutMatch) {
        await wait(55);
      }
      if (game.runId !== currentRun) return;
    }

    const hasSnowLeft = countSnowCells(game.snow) > 0;
    const isLastStage = game.stage === LEVELS.length - 1;

    if (!hasSnowLeft) {
      showModal(
        isLastStage ? 'Дворец очищен от снега!' : 'Весь снег убран!',
        isLastStage ? 'Ты победил Мышиного короля и прошёл все три уровня.' : 'В следующем зале встречаются орехи под двумя слоями снега.',
        isLastStage ? 'Играть снова' : 'Следующий уровень',
        isLastStage ? 0 : game.stage + 1
      );
    } else if (game.moves === 0) {
      showModal(
        'Ходы закончились',
        'Попробуй собирать ряды прямо через заснеженные орехи.',
        'Повторить уровень',
        game.stage
      );
    } else {
      const turnsUsed = LEVELS[game.stage].moves - game.moves;
      if (isLastStage && KING_THROW_TURNS.indexOf(turnsUsed) !== -1) {
        await throwSnowball(currentRun);
        if (game.runId !== currentRun) return;
      }

      if (!findLegalMove(game.cells, game.snow)) {
        game.cells = createFreshBoard(game.snow);
        getEl('status').textContent = 'Нет доступных ходов. Орехи перемешаны, снег остался на своих клетках.';
      }
    }
  }

  game.busy = false;
  renderBoard();
}

// ==================== КНОПКИ, СОБЫТИЯ И СТАРТ ====================
getEl('restart').onclick = function () {
  startAudio();
  setupLevel(0);
};

soundBtn.onclick = function () {
  settings.muted = !settings.muted;
  saveSettings();
  if (!settings.muted && game.active) {
    startAudio();
  }
};

getEl('settings').onclick = function () {
  cheatKeys = '';
  settingsDialog.showModal();
};

musicVolume.oninput = function () {
  settings.music = musicVolume.valueAsNumber;
  saveSettings();
};

effectsVolume.oninput = function () {
  settings.effects = effectsVolume.valueAsNumber;
  saveSettings();
};

motionToggle.onchange = function () {
  settings.reduceMotion = motionToggle.checked;
  saveSettings();
};

reducedMotion.addEventListener('change', applySettings);

document.addEventListener('keydown', function (event) {
  if (settingsDialog.open || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
  if (!event.code.startsWith('Key')) {
    if (event.key !== 'Shift') cheatKeys = '';
    return;
  }

  cheatKeys = (cheatKeys + event.code.slice(3)).slice(-4);
  if (cheatKeys === 'BOSS') {
    cheatKeys = '';
    startAudio();
    setupLevel(LEVELS.length - 1);
  }
});

applySettings();
setupLevel(0, false);
showModal(
  'Щелкунчик ждёт!',
  'Перетащи орех на соседнюю клетку или нажми два соседних ореха. Собери три одинаковых ореха в ряд, чтобы снять снег. Ряд из четырёх или больше даёт суперорех.',
  'Играть',
  0
);