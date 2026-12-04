'use strict';

// Настройки поля и уровней
const BOARD_SIZE = 7;
const TOTAL_CELLS = BOARD_SIZE * BOARD_SIZE;
const NUT_NAMES = ['Грецкий орех', 'Фундук', 'Миндаль', 'Фисташка', 'Каштан'];
const LEVELS = [
  { moves: 20, snow: 9, drifts: 0 },
  { moves: 24, snow: 14, drifts: 3 },
  { moves: 28, snow: 16, drifts: 5 },
];
const SNOWFLAKE_RAYS = [[0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];
const KING_THROW_TURNS = [3, 6, 9];
const SNOWFALL_INTERVAL = 40000;
const MAX_WEATHER_SNOW = 20;

// Состояние игры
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
let isMuted = false;
let musicTimer = null;
let snowfallTimer = null;
let dragState = null;
let ignoreNextClick = false;

function getEl(id) {
  return document.getElementById(id);
}

const boardEl = getEl('board');
const effectsEl = getEl('effects');
const snowballEl = getEl('snowball');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const overlayEl = getEl('overlay');
const chompEl = getEl('chomp');

function wait(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

// --- Логика поля ---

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

// Обычные орехи 0..4, суперорехи 5..9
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

  // Ищем ряды по горизонтали и по вертикали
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
  // Пересобираем поле, пока не будет стартовых троек и останется хотя бы 1 ход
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

  // Орехи под снегом остаются на месте, падают только те, что выше/ниже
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

  // Если луч задел другой суперорех — взрываем и его тоже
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

// --- Звук ---

function playTone(frequency, duration, volume, offset, type) {
  if (!offset) offset = 0;
  if (!type) type = 'sine';
  if (!audioCtx || isMuted) return;

  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  const startTime = audioCtx.currentTime + offset;

  osc.type = type;
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(volume, startTime);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start(startTime);
  osc.stop(startTime + duration);
}

function startAudio() {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context || isMuted) return;

  if (!audioCtx) {
    audioCtx = new Context();
  }
  audioCtx.resume().catch(function () {});

  if (musicTimer) return;
  const notes = [261.63, 293.66, 329.63, 392, 329.63, 293.66];
  let step = 0;

  musicTimer = setInterval(function () {
    if (game.active) {
      playTone(notes[step % notes.length], 0.55, 0.026);
      step++;
    }
  }, 410);
}

// --- Отрисовка и управление ---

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

    // Если палец почти не сдвинулся — это обычный клик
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
}

function showModal(title, message, buttonLabel, nextStage) {
  game.active = false;
  clearTimeout(snowfallTimer);
  getEl('mouse-king').classList.remove('entering');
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

// --- Анимации, уровни и ходы ---

function boardPosition(index) {
  return {
    x: ((index % BOARD_SIZE) + 0.5) * 100 / BOARD_SIZE,
    y: (Math.floor(index / BOARD_SIZE) + 0.5) * 100 / BOARD_SIZE,
  };
}

function showSnowflake(index) {
  const pos = boardPosition(index);
  const flake = document.createElement('span');
  flake.className = 'snowflake-burst';
  flake.textContent = '❄';
  flake.style.left = pos.x + '%';
  flake.style.top = pos.y + '%';
  effectsEl.appendChild(flake);
}

function showSnowfall() {
  if (reducedMotion.matches) return;
  for (let i = 0; i < 54; i++) {
    const flake = document.createElement('span');
    flake.className = 'falling-snow';
    flake.style.left = (Math.random() * 100) + '%';
    flake.style.animationDelay = (Math.random() * 380) + 'ms';
    flake.style.setProperty('--size', (3 + Math.random() * 5) + 'px');
    effectsEl.appendChild(flake);
  }
}

function clearEffects() {
  effectsEl.innerHTML = '';
}

function scheduleSnowfall(currentRun, delay) {
  if (delay === undefined) delay = SNOWFALL_INTERVAL;

  snowfallTimer = setTimeout(async function () {
    if (!game.active || game.runId !== currentRun) return;
    if (game.busy || dragState) {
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
    if (!reducedMotion.matches) {
      getEl('status').textContent = 'Снова пошёл снег…';
      showSnowfall();
      await wait(1000);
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

  if (!reducedMotion.matches) {
    const kingRect = getEl('mouse-king').querySelector('img').getBoundingClientRect();
    const cellRect = cellButtons[target].getBoundingClientRect();
    const x = kingRect.left + kingRect.width / 2;
    const y = kingRect.top + kingRect.height * 0.65;
    const dx = (cellRect.left + cellRect.width / 2) - x;
    const dy = (cellRect.top + cellRect.height / 2) - y;

    snowballEl.style.left = x + 'px';
    snowballEl.style.top = y + 'px';
    snowballEl.hidden = false;
    snowballEl.animate([
      { transform: 'translate(-50%, -50%) scale(.65)' },
      { transform: 'translate(calc(-50% + ' + (dx / 2) + 'px), calc(-50% + ' + (dy / 2 - 38) + 'px))' },
      { transform: 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px)) scale(.75)' },
    ], { duration: 460, easing: 'ease-in' });

    await wait(460);
    if (game.runId !== currentRun) return;
    snowballEl.hidden = true;
  }

  game.snow[target] = 1;
  getEl('status').textContent = 'Снежок Мышиного короля укрыл ещё один орех.';
  showSnowflake(target);
  renderBoard();
  await wait(reducedMotion.matches ? 0 : 280);
  if (game.runId === currentRun) {
    clearEffects();
  }
}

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

  const mouseKing = getEl('mouse-king');
  const isFinalStage = stageIndex === LEVELS.length - 1;
  mouseKing.hidden = !isFinalStage;
  mouseKing.classList.toggle('entering', isFinalStage);

  const level = LEVELS[stageIndex];
  const snow = createSnowCover(level);
  game.moves = level.moves;
  game.snow = [];
  for (let i = 0; i < TOTAL_CELLS; i++) {
    game.snow.push(0);
  }
  game.cells = createFreshBoard(snow);
  game.active = true;
  game.busy = true;
  game.selected = null;
  overlayEl.hidden = true;
  chompEl.classList.remove('show');

  if (showIntro && !reducedMotion.matches) {
    getEl('status').textContent = 'Начинается снегопад…';
    renderBoard();
    showSnowfall();
    await wait(1000);
    if (game.runId !== currentRun) return;
    clearEffects();
  }

  game.snow = snow;
  game.busy = false;
  getEl('status').textContent = 'Собирай ряды через заснеженные орехи, чтобы убрать снег.';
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

  if (isSuperNut(game.cells[firstIndex])) matched[firstIndex] = true;
  if (isSuperNut(game.cells[index])) matched[index] = true;

  if (!hasAnyMatch(matched)) {
    renderBoard();
    getEl('status').textContent = 'Нужны хотя бы три одинаковых ореха в ряду.';
    await wait(210);
    if (game.runId !== currentRun) return;
    swapCells(game.cells, firstIndex, index);
  } else {
    game.moves--;
    let streak = 0;

    while (hasAnyMatch(matched)) {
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

      const firstHit = Number(Object.keys(matched)[0]);
      const posX = ((firstHit % BOARD_SIZE) + 0.5) * 100 / BOARD_SIZE;
      const posY = (Math.floor(firstHit / BOARD_SIZE) + 0.5) * 100 / BOARD_SIZE;
      chompEl.style.setProperty('--x', posX + '%');
      chompEl.style.setProperty('--y', posY + '%');

      if (bursts.length > 0) {
        for (let b = 0; b < bursts.length; b++) {
          showSnowflake(bursts[b]);
        }
        playTone(620, 0.24, 0.075, 0, 'triangle');
        playTone(925, 0.24, 0.055, 0.065);
      } else {
        chompEl.classList.add('show');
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
      await wait(280);
      if (game.runId !== currentRun) return;

      chompEl.classList.remove('show');
      clearEffects();
      refillBoard(game.cells, game.snow, matched, upgrades);

      longMatches = [];
      matched = findMatches(game.cells, longMatches);
      renderBoard();

      if (hasAnyMatch(matched)) {
        await wait(130);
      }
      if (game.runId !== currentRun) return;
    }

    const hasSnowLeft = countSnowCells(game.snow) > 0;
    const isLastStage = game.stage === LEVELS.length - 1;

    if (!hasSnowLeft) {
      showModal(
        isLastStage ? 'Дворец очищен от снега!' : 'Весь снег убран!',
        isLastStage ? 'Ты прошёл все три уровня.' : 'В следующем зале встречаются орехи под двумя слоями снега.',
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

// --- Старт и кнопки ---

getEl('restart').onclick = function () {
  startAudio();
  setupLevel(0);
};

getEl('sound').onclick = function () {
  isMuted = !isMuted;
  const soundBtn = getEl('sound');
  soundBtn.textContent = isMuted ? 'Звук выключен' : 'Звук включён';
  soundBtn.setAttribute('aria-pressed', String(!isMuted));
  if (!isMuted) {
    startAudio();
  }
};

setupLevel(0, false);
showModal(
  'Щелкунчик ждёт!',
  'Перетащи орех на соседнюю клетку или нажми два соседних ореха. Собери три одинаковых ореха в ряд, чтобы снять снег. Ряд из четырёх или больше даёт суперорех.',
  'Играть',
  0
);