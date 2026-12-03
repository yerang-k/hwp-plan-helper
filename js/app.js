// Copyright (c) 2026 KIMYERANG (HWP 계획서 도우미). 무단 복제·배포·수정 금지
(function () {
  'use strict';

  var APP_VERSION = 'v2.0.0';
  var STORE = { key: 'hg.apiKey', model: 'hg.model', template: 'hg.template', headingStyle: 'hg.headingStyle', autoTable: 'hg.autoTable' };
  var MAX_UNDO = 20;

  var state = {
    template: null,       // Hwpx.loadTemplate 결과
    templateName: '',
    title: '',
    sections: [],         // [{heading, include, parts:[{type:'text',text}|{type:'table',intro,headers,rows}]}]
    undo: [],
    drafted: false,       // AI 초안을 한 번이라도 받았는지
    busy: false
  };

  var $ = function (id) { return document.getElementById(id); };
  var ui = {};
  ['versionBadge', 'helpBtn', 'settingsBtn', 'dropzone', 'fileInput', 'dzMain', 'dzSub', 'templateNotice',
    'topicInput', 'addSectionBtn', 'sectionList', 'generateBtn', 'paper', 'feedbackInput', 'targetSelect',
    'undoBtn', 'feedbackBtn', 'status', 'downloadBtn', 'settingsDialog', 'apiKeyInput', 'showKey', 'modelInput',
    'helpDialog', 'messageDialog', 'messageTitle', 'messageText', 'messageCancel', 'messageOk',
    'headingStyleRow', 'headingStyle', 'autoTable'
  ].forEach(function (id) { ui[id] = $(id); });

  // ------------------------------------------------------------ 작은 도우미

  function el(tag, props, children) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        if (k === 'class') node.className = props[k];
        else if (k === 'text') node.textContent = props[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), props[k]);
        else if (props[k] === true) node.setAttribute(k, '');
        else if (props[k] !== false && props[k] != null) node.setAttribute(k, props[k]);
      });
    }
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function store(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (e) { /* 저장 공간을 못 쓰는 환경이어도 앱은 계속 동작한다 */ }
  }

  function load(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function setStatus(text, isError) {
    ui.status.textContent = text;
    ui.status.classList.toggle('error', !!isError);
  }

  // 알림/확인 창. 확인을 누르면 true.
  function showMessage(title, text, confirm) {
    return new Promise(function (resolve) {
      ui.messageTitle.textContent = title;
      ui.messageText.textContent = text;
      ui.messageCancel.hidden = !confirm;
      ui.messageDialog.returnValue = '';
      ui.messageDialog.addEventListener('close', function () {
        resolve(ui.messageDialog.returnValue === 'ok');
      }, { once: true });
      ui.messageDialog.showModal();
    });
  }

  function includedSections() {
    return state.sections.filter(function (s) { return s.include; });
  }

  function hasContent() {
    return includedSections().some(function (s) {
      return s.parts.some(function (p) { return p.type === 'table' || p.text.trim(); });
    });
  }

  // 붙어 있는 글 조각은 하나로 합치고, 항목마다 글 칸이 최소 하나는 있게 한다.
  function normalizeParts(parts) {
    var out = [];
    (parts || []).forEach(function (p) {
      if (p.type === 'table') { out.push(p); return; }
      var last = out[out.length - 1];
      if (last && last.type === 'text') last.text += '\n' + p.text;
      else out.push({ type: 'text', text: p.text || '' });
    });
    if (!out.length) out.push({ type: 'text', text: '' });
    return out;
  }

  function snapshot() {
    return JSON.stringify({ title: state.title, sections: state.sections });
  }

  function pushUndo() {
    state.undo.push(snapshot());
    if (state.undo.length > MAX_UNDO) state.undo.shift();
  }

  function setBusy(busy, message) {
    state.busy = busy;
    ui.paper.classList.toggle('busy', busy);
    if (message) setStatus(message);
    refreshControls();
  }

  // 항목 머리표가 없는 양식인지(제목만 있는 양식·빈 문서) — 이때는 항목 구성도 AI가 정할 수 있다
  function isFree() {
    return !!state.template && state.template.info.free;
  }

  function refreshControls() {
    var ready = !!state.template && !state.busy;
    ui.generateBtn.disabled = !ready;
    ui.addSectionBtn.disabled = !ready;
    ui.feedbackBtn.disabled = !(ready && (hasContent() || state.drafted));
    ui.downloadBtn.disabled = !(ready && includedSections().length);
    ui.undoBtn.disabled = state.busy || !state.undo.length;
    ui.fileInput.disabled = state.busy;
  }

  // ------------------------------------------------------------ 양식 불러오기

  function bytesToBase64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }

  function base64ToBytes(b64) {
    var s = atob(b64);
    var bytes = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return bytes;
  }

  function applyTemplate(template, name, restored) {
    state.template = template;
    state.templateName = name;
    state.title = template.info.titleLines.join('\n');
    state.sections = template.info.sections.map(function (s) {
      return { heading: s.heading, include: true, parts: normalizeParts(s.text ? [{ type: 'text', text: s.text }] : []) };
    });
    state.undo = [];
    state.drafted = false;

    ui.dropzone.classList.add('loaded');
    ui.dzMain.textContent = '' + name;
    ui.dzSub.textContent = (template.info.free
      ? '항목 머리표가 없는 양식입니다'
      : '항목 ' + state.sections.length + '개를 찾았습니다') + ' · 다른 양식을 쓰려면 눌러서 바꾸세요';
    ui.headingStyleRow.hidden = !template.info.free;

    var notes = [];
    if (restored) notes.push('지난번에 쓴 양식을 다시 불러왔습니다.');
    if (template.info.free) {
      notes.push('항목 구성과 본문을 AI가 모두 새로 씁니다. 항목을 직접 정하려면 ③번에서 추가하세요.');
      if (template.info.existingChars) notes.push('양식에 이미 있는 글은 그대로 두고, 그 아래에 이어서 씁니다.');
    }
    if (template.info.droppedObjects) {
      notes.push('양식 본문에 있던 표·그림 ' + template.info.droppedObjects + '개는 새 문서로 옮겨지지 않습니다. (제목과 항목 머리표는 그대로 유지됩니다.)');
    }
    if (!template.info.hasTitle) notes.push('제목 칸을 찾지 못해 제목은 채우지 않습니다.');
    ui.templateNotice.hidden = !notes.length;
    ui.templateNotice.textContent = notes.join('\n');

    renderAll();
    setStatus('양식을 읽었습니다. 주제를 적고 [AI 계획서 초안 작성]을 누르세요.');
  }

  function emptyListText() {
    if (!state.template) return '양식을 올리면 항목이 표시됩니다.';
    return isFree()
      ? '비워 두면 AI가 항목을 알아서 구성합니다. 직접 정하려면 [+ 항목 추가]를 누르세요.'
      : '항목이 없습니다. [+ 항목 추가]로 만들어 주세요.';
  }

  function openTemplateFile(file) {
    if (!file || state.busy) return;
    var proceed = state.drafted
      ? showMessage('새 양식 열기', '지금 작성 중인 내용이 사라집니다.\n새 양식을 여시겠습니까?', true)
      : Promise.resolve(true);

    proceed.then(function (ok) {
      if (!ok) return;
      setBusy(true, '양식을 분석하는 중...');
      return file.arrayBuffer().then(function (buf) {
        var bytes = new Uint8Array(buf);
        return Hwpx.loadTemplate(bytes).then(function (template) {
          applyTemplate(template, file.name, false);
          store(STORE.template, JSON.stringify({ name: file.name, data: bytesToBase64(bytes) }));
        });
      }).catch(function (err) {
        setStatus('양식을 읽지 못했습니다.', true);
        return showMessage('양식을 읽지 못했습니다', err.message || String(err));
      }).then(function () { setBusy(false); });
    });
  }

  function restoreTemplate() {
    var saved = load(STORE.template);
    if (!saved) return;
    try {
      var obj = JSON.parse(saved);
      Hwpx.loadTemplate(base64ToBytes(obj.data)).then(function (template) {
        applyTemplate(template, obj.name, true);
        refreshControls();
      }).catch(function () { store(STORE.template, null); });
    } catch (e) {
      store(STORE.template, null);
    }
  }

  // ------------------------------------------------------------ 항목 목록(왼쪽)

  function numeralFor(section) {
    var idx = includedSections().indexOf(section);
    if (idx < 0) return '–';
    var nums = state.template ? state.template.info.numerals : [];
    return nums[idx] || Hwpx.numeralAt(idx);
  }

  function renderSectionList() {
    var list = ui.sectionList;
    list.textContent = '';
    if (!state.sections.length) {
      list.appendChild(el('li', { class: 'empty', text: emptyListText() }));
      return;
    }
    state.sections.forEach(function (sec, i) {
      var nameInput = el('input', {
        type: 'text', value: sec.heading, 'aria-label': '항목 이름', placeholder: '항목 이름',
        oninput: function () {
          sec.heading = nameInput.value;
          renderPreview();
          renderTargets();
        }
      });
      var check = el('input', {
        type: 'checkbox', 'aria-label': '이 항목 넣기', checked: sec.include,
        onchange: function () {
          sec.include = check.checked;
          renderAll();
        }
      });
      list.appendChild(el('li', { class: 'section-item' + (sec.include ? '' : ' off') }, [
        check,
        el('span', { class: 'num', text: numeralFor(sec) }),
        nameInput,
        el('button', { class: 'icon-btn', type: 'button', title: '위로', 'aria-label': '위로', disabled: i === 0, text: '▲', onclick: function () { moveSection(i, -1); } }),
        el('button', { class: 'icon-btn', type: 'button', title: '아래로', 'aria-label': '아래로', disabled: i === state.sections.length - 1, text: '▼', onclick: function () { moveSection(i, 1); } }),
        el('button', { class: 'icon-btn danger', type: 'button', title: '항목 삭제', 'aria-label': '항목 삭제', text: '✕', onclick: function () { removeSection(i); } })
      ]));
    });
  }

  function moveSection(i, dir) {
    var j = i + dir;
    if (j < 0 || j >= state.sections.length) return;
    var tmp = state.sections[i];
    state.sections[i] = state.sections[j];
    state.sections[j] = tmp;
    renderAll();
  }

  function removeSection(i) {
    var sec = state.sections[i];
    var filled = sec.parts.some(function (p) { return p.type === 'table' || p.text.trim(); });
    var go = filled
      ? showMessage('항목 삭제', '「' + (sec.heading || '이름 없는 항목') + '」 항목과 그 내용을 삭제할까요?', true)
      : Promise.resolve(true);
    go.then(function (ok) {
      if (!ok) return;
      pushUndo();
      state.sections.splice(i, 1);
      renderAll();
    });
  }

  function addSection() {
    state.sections.push({ heading: '새 항목', include: true, parts: normalizeParts([]) });
    renderAll();
    var inputs = ui.sectionList.querySelectorAll('input[type="text"]');
    var last = inputs[inputs.length - 1];
    if (last) { last.focus(); last.select(); }
  }

  function renderTargets() {
    var prev = ui.targetSelect.value;
    ui.targetSelect.textContent = '';
    ui.targetSelect.appendChild(el('option', { value: 'all', text: '전체' }));
    state.sections.forEach(function (sec, i) {
      if (!sec.include) return;
      ui.targetSelect.appendChild(el('option', { value: String(i), text: numeralFor(sec) + ' ' + (sec.heading || '(이름 없음)') }));
    });
    var keep = Array.prototype.some.call(ui.targetSelect.options, function (o) { return o.value === prev; });
    ui.targetSelect.value = keep ? prev : 'all';
  }

  // ------------------------------------------------------------ 미리보기(오른쪽)

  function autoSize(area) {
    area.style.height = 'auto';
    area.style.height = (area.scrollHeight + 2) + 'px';
  }

  function resizeAll() {
    Array.prototype.forEach.call(ui.paper.querySelectorAll('textarea'), autoSize);
  }

  function renderTable(sec, part) {
    var table = el('table', { class: 'doc-table' });
    var cols = Math.max(part.headers.length, part.rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0), 1);

    function cell(tag, get, set) {
      var node = el(tag, { contenteditable: 'plaintext-only', text: get() });
      // 일부 브라우저는 plaintext-only를 지원하지 않는다
      if (node.contentEditable !== 'plaintext-only') node.contentEditable = 'true';
      node.addEventListener('input', function () { set(node.textContent.replace(/\n/g, ' ')); });
      return node;
    }

    if (part.headers.length) {
      var hr = el('tr');
      for (var c = 0; c < cols; c++) {
        (function (c) {
          hr.appendChild(cell('th', function () { return part.headers[c] || ''; }, function (v) { part.headers[c] = v; }));
        })(c);
      }
      table.appendChild(el('thead', null, [hr]));
    }
    var tbody = el('tbody');
    part.rows.forEach(function (row) {
      var tr = el('tr');
      for (var c = 0; c < cols; c++) {
        (function (c) {
          tr.appendChild(cell('td', function () { return row[c] || ''; }, function (v) { row[c] = v; }));
        })(c);
      }
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    var intro = el('input', {
      class: 'doc-table-intro', type: 'text', value: part.intro || '', placeholder: '(표 위 설명 — 비워 둘 수 있습니다)', 'aria-label': '표 위 설명',
      oninput: function () { part.intro = intro.value; }
    });

    return el('div', { class: 'doc-table-wrap' }, [
      intro,
      table,
      el('div', { class: 'table-tools' }, [
        el('button', {
          class: 'btn mini', type: 'button', text: '+ 행 추가',
          onclick: function () {
            var blank = [];
            for (var i = 0; i < cols; i++) blank.push('');
            part.rows.push(blank);
            renderPreview();
          }
        }),
        el('button', {
          class: 'btn mini', type: 'button', text: '표 삭제',
          onclick: function () {
            pushUndo();
            sec.parts = normalizeParts(sec.parts.filter(function (p) { return p !== part; }));
            renderPreview();
            refreshControls();
          }
        })
      ])
    ]);
  }

  function renderPreview() {
    var paper = ui.paper;
    var scroll = paper.scrollTop;
    paper.textContent = '';

    if (!state.template) {
      paper.appendChild(el('div', { class: 'paper-empty' }, [
        el('p', { text: '① 계획서 양식(.hwpx)을 올리고  ② 주제를 적은 뒤  ③ [AI 계획서 초안 작성]을 누르세요.' })
      ]));
      return;
    }

    if (state.template.info.hasTitle) {
      var title = el('textarea', {
        class: 'doc-title', rows: '1', placeholder: '계획서 제목', 'aria-label': '계획서 제목',
        oninput: function () { state.title = title.value; autoSize(title); }
      });
      title.value = state.title;
      paper.appendChild(title);
    }

    if (!includedSections().length) {
      paper.appendChild(el('p', {
        class: 'doc-hint',
        text: isFree() ? '주제를 적고 [AI 계획서 초안 작성]을 누르면, AI가 항목을 구성해 여기에 채웁니다.' : '넣을 항목을 하나 이상 골라 주세요.'
      }));
    }

    var plainHeading = (isFree() && ui.headingStyle.value !== 'box') ||
      !!(state.template && state.template.info.plainHeads);
    includedSections().forEach(function (sec) {
      var box = el('div', { class: 'doc-section' }, [
        el('div', { class: 'doc-heading' + (plainHeading ? ' plain' : '') }, [
          el('span', { class: 'num', text: numeralFor(sec) }),
          el('span', { class: 'name', text: sec.heading || '(이름 없음)' })
        ])
      ]);
      sec.parts.forEach(function (part) {
        if (part.type === 'table') {
          box.appendChild(renderTable(sec, part));
          return;
        }
        var area = el('textarea', {
          class: 'doc-text', rows: '1', spellcheck: 'false', 'aria-label': (sec.heading || '항목') + ' 내용',
          placeholder: '내용이 여기에 채워집니다. 직접 입력해도 됩니다.',
          oninput: function () {
            part.text = area.value;
            autoSize(area);
            refreshControls();
          }
        });
        area.value = part.text;
        box.appendChild(area);
      });
      paper.appendChild(box);
    });

    resizeAll();
    paper.scrollTop = scroll;
  }

  function renderAll() {
    renderSectionList();
    renderTargets();
    renderPreview();
    refreshControls();
  }

  // ------------------------------------------------------------ AI 요청

  function apiOptions() {
    var apiKey = (load(STORE.key) || '').trim();
    if (!apiKey) {
      showMessage('API 키가 필요합니다', 'Gemini API 키를 먼저 넣어 주세요.').then(openSettings);
      return null;
    }
    return { apiKey: apiKey, model: (load(STORE.model) || '').trim() || Gemini.DEFAULT_MODEL };
  }

  function checkHeadings(sections) {
    if (!sections.length) {
      showMessage('항목이 없습니다', isFree()
        ? '먼저 [AI 계획서 초안 작성]으로 항목을 만들거나, ③번에서 항목을 추가해 주세요.'
        : '모든 항목을 뺄 수는 없습니다. 최소 한 항목은 남겨 주세요.');
      return false;
    }
    if (sections.some(function (s) { return !s.heading.trim(); })) {
      showMessage('항목 이름을 확인해 주세요', '이름이 비어 있는 항목이 있습니다. 이름을 적거나 항목을 빼 주세요.');
      return false;
    }
    return true;
  }

  function generate() {
    var topic = ui.topicInput.value.trim();
    if (!topic) {
      showMessage('주제를 적어 주세요', '작성할 계획서의 주제와 조건을 ②번 칸에 적어 주세요.').then(function () { ui.topicInput.focus(); });
      return;
    }
    var targets = includedSections();
    // 머리표 없는 양식에서 항목을 비워 두었으면 항목 구성도 AI에게 맡긴다
    var own = isFree() && !targets.length;
    if (!own && !checkHeadings(targets)) return;
    var opts = apiOptions();
    if (!opts) return;

    var go = state.drafted
      ? showMessage('초안 다시 작성', '지금 미리보기에 있는 내용을 지우고 새 초안으로 바꿉니다.\n계속할까요? ([되돌리기]로 복구할 수 있습니다.)', true)
      : Promise.resolve(true);

    go.then(function (ok) {
      if (!ok) return;
      opts.topic = topic;
      opts.headings = targets.map(function (s) { return s.heading.trim(); });
      // 양식의 원래 제목(학교명이 들어 있을 수 있음)은 AI에게 보내지 않는다. 줄 수만 알리고,
      // AI가 ○○학교로 써 둔 자리는 양식 제목에서 찾은 학교명으로 브라우저 안에서 바꾼다.
      var templateTitle = state.template.info.titleLines;
      var schoolName = Gemini.maskSchoolNames(templateTitle.join('\n')).name;
      opts.titleLineCount = templateTitle.length;
      opts.autoTable = ui.autoTable.checked;

      setBusy(true, 'AI가 계획서 초안을 쓰고 있습니다... (항목이 많으면 1~2분 걸릴 수 있습니다)');
      ui.generateBtn.textContent = '초안 작성 중...';
      return Gemini.generateDraft(opts).then(function (result) {
        pushUndo();
        if (result.title) state.title = Gemini.restoreSchoolName(result.title, schoolName);
        var missed = [];
        if (own) {
          var skipped = state.sections.filter(function (s) { return !s.include; });
          targets = result.headings.map(function (h) { return { heading: h, include: true, parts: [] }; });
          state.sections = targets.concat(skipped);
        }
        targets.forEach(function (sec, i) {
          if (result.sections[i] && result.sections[i].length) sec.parts = normalizeParts(result.sections[i]);
          else { sec.parts = normalizeParts([]); missed.push(sec.heading); }
        });
        state.drafted = true;
        renderAll();
        ui.paper.scrollTop = 0;
        if (missed.length) {
          setStatus('초안을 채웠지만 AI가 비워 둔 항목이 있습니다: ' + missed.join(', ') + ' — 적용 대상을 그 항목으로 골라 수정 요청을 해 보세요.', true);
        } else {
          setStatus('초안을 채웠습니다. 미리보기에서 바로 고치거나 AI에게 수정을 요청하세요.');
        }
      }).catch(function (err) {
        setStatus('초안 작성에 실패했습니다.', true);
        return showMessage('초안 작성 실패', err.message || String(err));
      }).then(function () {
        ui.generateBtn.textContent = 'AI 계획서 초안 작성';
        setBusy(false);
      });
    });
  }

  function applyFeedback() {
    if (ui.feedbackBtn.disabled) return;
    var feedback = ui.feedbackInput.value.trim();
    if (!feedback) {
      showMessage('수정 요청을 적어 주세요', 'AI에게 요청할 수정 내용을 적어 주세요.').then(function () { ui.feedbackInput.focus(); });
      return;
    }
    var included = includedSections();
    if (!checkHeadings(included)) return;
    var opts = apiOptions();
    if (!opts) return;

    var scope = ui.targetSelect.value;
    var targets = [];
    included.forEach(function (sec, i) {
      if (scope === 'all' || state.sections[Number(scope)] === sec) targets.push(i);
    });
    if (!targets.length) targets = included.map(function (_s, i) { return i; });

    opts.feedback = feedback;
    // 제목 속 학교명은 ○○학교로 가려서 보내고, 돌아온 제목에서 되돌린다
    var maskedTitle = Gemini.maskSchoolNames(state.title);
    opts.title = maskedTitle.text;
    opts.sections = included.map(function (s) { return { heading: s.heading.trim(), parts: s.parts }; });
    opts.targets = targets;

    setBusy(true, 'AI가 수정 요청을 반영하고 있습니다...');
    ui.feedbackBtn.textContent = '수정 중';
    Gemini.modifyDraft(opts).then(function (result) {
      pushUndo();
      if (result.title) state.title = Gemini.restoreSchoolName(result.title, maskedTitle.name);
      targets.forEach(function (idx, k) {
        if (result.sections[k]) included[idx].parts = normalizeParts(result.sections[k]);
      });
      state.drafted = true;
      ui.feedbackInput.value = '';
      renderAll();
      setStatus('수정 요청을 반영했습니다. 마음에 들지 않으면 [되돌리기]를 누르세요.');
    }).catch(function (err) {
      setStatus('수정에 실패했습니다.', true);
      return showMessage('수정 실패', err.message || String(err));
    }).then(function () {
      ui.feedbackBtn.textContent = '수정 반영';
      setBusy(false);
    });
  }

  function undo() {
    var prev = state.undo.pop();
    if (!prev) return;
    var obj = JSON.parse(prev);
    state.title = obj.title;
    state.sections = obj.sections;
    renderAll();
    setStatus('직전 상태로 되돌렸습니다.');
  }

  // ------------------------------------------------------------ 내려받기

  function timestamp() {
    var d = new Date();
    function two(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '_' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds());
  }

  function downloadName() {
    var base = state.title.replace(/\s*\n\s*/g, ' ').replace(/[\\/:*?"<>|]/g, '').trim() ||
      state.templateName.replace(/\.hwpx$/i, '') + '_완성';
    return base.slice(0, 80) + '_' + timestamp() + '.hwpx';
  }

  function download() {
    var included = includedSections();
    if (!checkHeadings(included)) return;
    setBusy(true, '한글 파일을 만드는 중...');
    var model = {
      title: state.title,
      headingStyle: ui.headingStyle.value,
      sections: included.map(function (s) { return { heading: s.heading.trim(), parts: s.parts }; })
    };
    var name = downloadName();
    Promise.resolve().then(function () {
      return Hwpx.buildDocument(state.template, model);
    }).then(function (bytes) {
      var url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      var a = el('a', { href: url, download: name });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
      setStatus('내려받았습니다: ' + name + ' — 한글에서 열어 확인하세요.');
    }).catch(function (err) {
      setStatus('파일을 만들지 못했습니다.', true);
      return showMessage('파일 만들기 실패', err.message || String(err));
    }).then(function () { setBusy(false); });
  }

  // ------------------------------------------------------------ 설정

  function openSettings() {
    ui.apiKeyInput.value = load(STORE.key) || '';
    ui.modelInput.value = load(STORE.model) || Gemini.DEFAULT_MODEL;
    ui.showKey.checked = false;
    ui.apiKeyInput.type = 'password';
    ui.settingsDialog.returnValue = '';
    ui.settingsDialog.showModal();
  }

  // ------------------------------------------------------------ 이벤트 연결

  ui.versionBadge.textContent = APP_VERSION;

  ui.fileInput.addEventListener('change', function () {
    openTemplateFile(ui.fileInput.files[0]);
    ui.fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach(function (type) {
    ui.dropzone.addEventListener(type, function (e) { e.preventDefault(); ui.dropzone.classList.add('over'); });
  });
  ['dragleave', 'drop'].forEach(function (type) {
    ui.dropzone.addEventListener(type, function (e) { e.preventDefault(); ui.dropzone.classList.remove('over'); });
  });
  ui.dropzone.addEventListener('drop', function (e) {
    openTemplateFile(e.dataTransfer && e.dataTransfer.files[0]);
  });
  // 칸 밖에 파일을 떨어뜨려도 브라우저가 파일을 열어 버리지 않게 한다
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });

  ui.addSectionBtn.addEventListener('click', addSection);
  ui.generateBtn.addEventListener('click', generate);
  ui.feedbackBtn.addEventListener('click', applyFeedback);
  ui.feedbackInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); applyFeedback(); }
  });
  ui.undoBtn.addEventListener('click', undo);
  ui.downloadBtn.addEventListener('click', download);

  ui.headingStyle.value = load(STORE.headingStyle) === 'box' ? 'box' : 'plain';
  ui.autoTable.checked = load(STORE.autoTable) !== 'off';
  ui.autoTable.addEventListener('change', function () {
    store(STORE.autoTable, ui.autoTable.checked ? null : 'off');
  });
  ui.headingStyle.addEventListener('change', function () {
    store(STORE.headingStyle, ui.headingStyle.value);
    renderPreview();
  });

  ui.settingsBtn.addEventListener('click', openSettings);
  ui.helpBtn.addEventListener('click', function () { ui.helpDialog.showModal(); });
  ui.showKey.addEventListener('change', function () {
    ui.apiKeyInput.type = ui.showKey.checked ? 'text' : 'password';
  });
  ui.settingsDialog.addEventListener('close', function () {
    if (ui.settingsDialog.returnValue !== 'save') return;
    store(STORE.key, ui.apiKeyInput.value.trim() || null);
    var model = ui.modelInput.value.trim();
    store(STORE.model, model && model !== Gemini.DEFAULT_MODEL ? model : null);
    setStatus('설정을 저장했습니다.');
  });

  window.addEventListener('resize', resizeAll);
  window.addEventListener('beforeunload', function (e) {
    if (state.drafted) { e.preventDefault(); e.returnValue = ''; }
  });

  renderAll();
  restoreTemplate();
})();
