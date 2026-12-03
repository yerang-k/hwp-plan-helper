// Copyright (c) 2026 KIMYERANG (HWP 계획서 도우미). 무단 복제·배포·수정 금지
//
// Gemini 호출부. AI에게는 '구조화된 JSON'만 받고, 항목 기호(가. / 1) / 가) / ※)는
// 여기서 규칙대로 직접 붙인다. 그래야 번호가 건너뛰거나 틀리는 일이 없다.
(function (global) {
  'use strict';

  // 구글이 가장 새 Flash 모델로 자동 연결해 주는 별칭. 새 모델이 나와도 코드를 고칠 필요가 없다.
  var DEFAULT_MODEL = 'gemini-flash-latest';
  var ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
  var TIMEOUT_MS = 180000;
  var SYMBOLS = '가나다라마바사아자차카타파하';

  var BLOCKS_SCHEMA = {
    type: 'ARRAY',
    description: '이 항목의 본문. 순서가 있는 문단/표 블록 목록.',
    items: {
      type: 'OBJECT',
      properties: {
        kind: { type: 'STRING', description: "'text' 또는 'table'. 생략하면 'text'." },
        level: { type: 'INTEGER', description: 'kind가 text일 때. 0=번호 없는 문단, 1=가.나.다. 최상위, 2=1)2)3) 하위, 3=가)나) 세부' },
        text: { type: 'STRING', description: 'kind가 text일 때 그 항목의 내용. 기호나 번호를 직접 붙이지 않는다.' },
        note: { type: 'STRING', description: '참고/유의/단서 사항일 때만 채운다. 채우면 ※ 기호로 표시된다.' },
        intro: { type: 'STRING', description: 'kind가 table일 때 표 바로 위 한 문장(선택).' },
        headers: { type: 'ARRAY', items: { type: 'STRING' }, description: 'kind가 table일 때 표의 머리 행.' },
        rows: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'STRING' } }, description: 'kind가 table일 때 표의 내용 행들.' }
      }
    }
  };

  function buildSchema(withTitle) {
    var props = {
      sections: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: { heading: { type: 'STRING' }, blocks: BLOCKS_SCHEMA },
          required: ['heading', 'blocks']
        }
      }
    };
    var required = ['sections'];
    if (withTitle) {
      props.title = { type: 'STRING', description: '계획서 제목. 번호나 기호를 붙이지 않는다.' };
      required.unshift('title');
    }
    return { type: 'OBJECT', properties: props, required: required };
  }

  var KEEP_HEADINGS = '- sections에는 아래 [항목 목록]의 항목을 같은 순서, 같은 이름(heading)으로 하나도 빠짐없이 담으세요. 항목을 더하거나 빼지 마세요.';
  var OWN_HEADINGS = '- sections에는 이 계획서에 알맞은 항목을 직접 구성해 4~6개 담으세요. heading에는 "추진 목적", "운영 개요", "세부 추진 계획", "기대 효과"처럼 ' +
    '학교 계획서에서 흔히 쓰는 짧은 명사형 항목 이름만 쓰고, 번호나 기호는 붙이지 마세요. 사용자가 항목을 지정했다면 그대로 따르세요.';

  // 표를 언제 쓸지. 기본은 '요청이 있을 때만', 표 자동 사용을 켜면 AI가 내용을 보고 정한다.
  var TABLE_WHEN_ASKED = '  - kind "table": 사용자의 요청에 "표"라는 말이 분명히 있을 때만 사용하세요.';
  var TABLE_WHEN_AUTO = [
    '  - kind "table": 글보다 표가 알아보기 쉬운 내용은 요청이 없어도 표로 정리하세요.',
    '    - 표로 쓸 내용: 같은 속성을 가진 항목이 3개 이상 나열되는 내용.',
    '      예) 일자·시간별 일정, 예산 내역(항목·산출 근거·금액), 업무 분장(담당·역할), 대상·단계별 운영 내용, 준비물·물품 목록',
    '    - 표로 쓰지 않을 내용: 목적·방침·기대 효과 같은 서술, 항목이 2개 이하인 내용, 한 칸에 긴 문장이 들어가야 하는 내용.',
    '    - 계획서 하나에 표는 보통 1~3개면 충분합니다. 표로 만든 내용을 글로 다시 풀어 쓰지 마세요.',
    '    - 열은 2~5개, 칸 내용은 짧은 명사구로 쓰세요. 같은 일자·구분이 여러 행에 걸치면 행마다 같은 값을 그대로 반복해 쓰세요(프로그램이 한 칸으로 합칩니다).',
    '    - 금액은 "50,000원"처럼 쓰고, 예산 표의 마지막 행은 첫 칸을 "합계"로 하세요.',
    '    - 사용자가 표를 쓰지 말라고 했으면 쓰지 마세요.'
  ].join('\n');

  var FORMAT_GUIDE = [
    '[응답 형식 안내]',
    KEEP_HEADINGS,
    '- 각 항목의 본문은 blocks에 담습니다. blocks는 순서가 있는 배열이라 문단과 표를 원하는 순서로 섞을 수 있습니다.',
    '  - kind "text"(기본값): {level, text} 또는 참고 사항이면 {note}만 채웁니다.',
    '    - level 0: 번호 없이 한두 문장으로 충분한 서술',
    '    - level 1: 최상위 항목 (가. 나. 다. 로 표시됨)',
    '    - level 2: level 1 아래 하위 항목 (1) 2) 3) 으로 표시됨)',
    '    - level 3: 더 깊은 세부 항목 (가) 나) 로 표시됨, 꼭 필요할 때만)',
    '    - text에는 "가.", "1)", "-", "•" 같은 기호나 번호를 직접 쓰지 마세요. 프로그램이 자동으로 붙입니다.',
    TABLE_WHEN_ASKED,
    '    intro(표 위 한 줄 설명, 선택), headers, rows를 채웁니다. headers(머리 행: 구분, 일시, 내용 같은 칸 이름)는 절대 빠뜨리지 마세요.',
    '    모든 행의 칸 수는 headers와 같아야 하고, rows에는 머리 행을 다시 넣지 않습니다.',
    '- 문체는 공문서·학교 계획서에 어울리는 간결한 개조식(명사형 종결)으로 쓰세요.'
  ].join('\n');

  // ------------------------------------------------------------ 기호 붙이기

  function renderOutlineLine(raw, counters) {
    var note = String(raw.note || '').trim();
    if (note) return '※ ' + note;

    var text = String(raw.text || '').trim();
    if (!text) return '';

    var level = parseInt(raw.level, 10) || 0;
    if (level <= 0) return text;
    if (level === 1) {
      counters[0] += 1; counters[1] = 0; counters[2] = 0;
      return (SYMBOLS[counters[0] - 1] || String(counters[0])) + '. ' + text;
    }
    if (level === 2) {
      counters[1] += 1; counters[2] = 0;
      return '  ' + counters[1] + ') ' + text;
    }
    counters[2] += 1;
    return '    ' + (SYMBOLS[counters[2] - 1] || String(counters[2])) + ') ' + text;
  }

  // AI가 준 blocks를 화면·문서에서 쓰는 parts([{type:'text',text}|{type:'table',…}])로 바꾼다.
  // 표가 중간에 끼어도 가.나.다. 번호는 항목 전체에서 이어진다.
  function blocksToParts(blocks) {
    var parts = [];
    var lines = [];
    var counters = [0, 0, 0];

    function flush() {
      if (lines.length) parts.push({ type: 'text', text: lines.join('\n') });
      lines = [];
    }

    (Array.isArray(blocks) ? blocks : []).forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      var kind = String(raw.kind || 'text').trim().toLowerCase();
      if (kind === 'table') {
        var headers = (raw.headers || []).map(function (h) { return String(h == null ? '' : h).trim(); });
        var rows = (raw.rows || []).map(function (row) {
          return (row || []).map(function (c) { return String(c == null ? '' : c).trim(); });
        }).filter(function (row) { return row.length; });
        if (headers.length || rows.length) {
          flush();
          parts.push({ type: 'table', intro: String(raw.intro || '').trim(), headers: headers, rows: rows });
        }
        // 표 블록에 참고 문구를 같이 담아 보내는 경우가 있어, 표 아래 ※ 줄로 살린다
        var tableNote = String(raw.note || '').trim();
        if (tableNote) lines.push('※ ' + tableNote);
        return;
      }
      var line = renderOutlineLine(raw, counters);
      if (line) lines.push(line);
    });
    flush();
    return parts;
  }

  // ------------------------------------------------------------ API 호출

  function friendlyError(status, body) {
    var msg = '';
    try { msg = JSON.parse(body).error.message || ''; } catch (e) { msg = body || ''; }
    if (/API key not valid|API_KEY_INVALID/i.test(msg) || status === 401 || status === 403) {
      return 'Gemini API 키가 올바르지 않습니다.\n\n오른쪽 위 [설정]에서 키를 다시 확인해 주세요.';
    }
    if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
      return '지금 쓸 수 있는 무료 AI 요청 횟수를 다 썼습니다.\n\n잠시 뒤(또는 다음 날 사용량이 초기화된 뒤) 다시 시도해 주세요.';
    }
    if (status === 404) {
      return 'AI 모델을 찾지 못했습니다.\n\n[설정]의 모델 이름을 확인해 주세요. (기본값: ' + DEFAULT_MODEL + ')';
    }
    if (status === 503 || status === 500 || /overloaded|UNAVAILABLE/i.test(msg)) {
      return 'AI 서버가 잠시 혼잡합니다. 잠시 후 같은 요청을 다시 눌러 주세요.';
    }
    return 'AI 요청이 실패했습니다. (' + status + ')\n' + msg;
  }

  function parseJson(text) {
    var t = String(text || '').trim().replace(/^```(?:json)?/, '').replace(/```$/, '').trim();
    try {
      return JSON.parse(t);
    } catch (e) {
      throw new Error('AI 응답을 해석하지 못했습니다. 같은 요청을 한 번 더 시도해 주세요.');
    }
  }

  function callGemini(opts, prompt, schema) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
    var url = ENDPOINT + encodeURIComponent(opts.model || DEFAULT_MODEL) + ':generateContent';

    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': opts.apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: schema }
      }),
      signal: controller.signal
    }).then(function (res) {
      return res.text().then(function (body) {
        if (!res.ok) throw new Error(friendlyError(res.status, body));
        var data = JSON.parse(body);
        var cand = (data.candidates || [])[0];
        var text = cand && cand.content && (cand.content.parts || []).map(function (p) { return p.text || ''; }).join('');
        if (!text) throw new Error('AI가 내용을 돌려주지 않았습니다. 요청 문구를 조금 바꿔 다시 시도해 주세요.');
        return parseJson(text);
      });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('AI 응답이 너무 오래 걸려 중단했습니다.\n\n항목이 많을수록 오래 걸립니다. 잠시 후 다시 시도해 주세요.');
      }
      if (err instanceof TypeError) {
        throw new Error('AI 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.');
      }
      throw err;
    }).finally(function () { clearTimeout(timer); });
  }

  // AI가 돌려준 sections를 요청한 항목 순서에 맞춘다(이름이 같으면 이름으로, 아니면 순서로).
  function alignSections(headings, raw) {
    var list = Array.isArray(raw) ? raw : [];
    if (!list.length) throw new Error('AI가 내용을 돌려주지 않았습니다. 같은 요청을 한 번 더 시도해 주세요.');
    var used = {};
    return headings.map(function (heading, i) {
      var hit = -1;
      for (var k = 0; k < list.length; k++) {
        if (!used[k] && list[k] && String(list[k].heading || '').replace(/\s/g, '') === heading.replace(/\s/g, '')) { hit = k; break; }
      }
      if (hit < 0 && list[i] && !used[i]) hit = i;
      if (hit < 0) return null;
      used[hit] = true;
      return blocksToParts(list[hit].blocks);
    });
  }

  // ------------------------------------------------------------ 학교명 가리기
  // 양식 제목에는 학교명이 들어 있는 경우가 많다. 양식의 원래 제목은 AI에게 보내지 않고(줄 수만 알린다),
  // 미리보기 제목을 보낼 때도 '…학교' 이름은 자리표시(○○학교)로 바꿔 보낸 뒤, 돌아온 글에서 브라우저 안에서 되돌린다.
  var SCHOOL_PLACEHOLDER = '○○학교';
  var SCHOOL_RE = /[0-9A-Za-z가-힣]+학교/g;
  // 이름만으로는 어느 학교인지 알 수 없는 낱말은 가리지 않는다
  var GENERIC_SCHOOL = ['초등학교', '중학교', '고등학교', '대학교', '여자중학교', '여자고등학교', '특수학교', '대안학교'];

  // 반환: { text: 학교명을 ○○학교로 바꾼 글, name: 처음 찾은 학교명(없으면 '') }
  function maskSchoolNames(text) {
    var name = '';
    var masked = String(text || '').replace(SCHOOL_RE, function (m) {
      if (GENERIC_SCHOOL.indexOf(m) >= 0) return m;
      if (!name) name = m;
      return SCHOOL_PLACEHOLDER;
    });
    return { text: masked, name: name };
  }

  function restoreSchoolName(text, name) {
    if (!text || !name) return text;
    return String(text).split(SCHOOL_PLACEHOLDER).join(name);
  }

  // 양식의 원래 제목은 보내지 않고 줄 수만 알려 준다
  function titleGuide(lineCount) {
    var school = '  (학교명이 들어갈 자리에는, 사용자가 위 요구사항에서 학교명을 따로 말하지 않았다면 "' + SCHOOL_PLACEHOLDER + '"라고 쓰세요.)';
    if (lineCount > 1) {
      return '- title은 ' + lineCount + '줄로 쓰고, 줄 사이는 줄바꿈 문자로 구분하세요.\n' + school;
    }
    if (lineCount === 1) {
      return '- title은 한 줄로 쓰세요.\n' + school;
    }
    return '- title은 계획서 제목 한 줄로 쓰세요. (예: 2026학년도 ○○ 운영 계획)';
  }

  // 초안 작성: { title, headings, sections: [parts|null, …] } (sections는 headings와 같은 순서)
  function generateDraft(opts) {
    // 항목 목록이 비어 있으면(머리표 없는 양식) 항목 구성까지 AI에게 맡긴다
    var own = !opts.headings.length;
    var prompt = [
      '당신은 공문서 및 학교 계획서 작성 전문가입니다.',
      '사용자가 작성하려는 계획서의 주제와 요구사항은 다음과 같습니다.',
      '---',
      opts.topic,
      '---',
      '',
      own ? '이 요구사항에 맞게 계획서의 제목, 항목 구성, 각 항목의 본문을 작성해 주세요.'
        : '이 요구사항에 맞게 계획서의 제목과 아래 항목들의 본문을 작성해 주세요.',
      '',
      own ? '' : '[항목 목록]\n' + opts.headings.map(function (h, i) { return (i + 1) + '. ' + h; }).join('\n') + '\n',
      (own ? FORMAT_GUIDE.replace(KEEP_HEADINGS, OWN_HEADINGS) : FORMAT_GUIDE)
        .replace(TABLE_WHEN_ASKED, opts.autoTable ? TABLE_WHEN_AUTO : TABLE_WHEN_ASKED),
      titleGuide(opts.titleLineCount || 0)
    ].join('\n');

    function attempt() {
      return callGemini(opts, prompt, buildSchema(true)).then(function (raw) {
        var title = String(raw.title || '').trim();
        if (!own) {
          return { title: title, headings: opts.headings, sections: alignSections(opts.headings, raw.sections) };
        }
        var list = (Array.isArray(raw.sections) ? raw.sections : []).filter(function (s) {
          return s && String(s.heading || '').trim();
        });
        if (!list.length) throw new Error('AI가 내용을 돌려주지 않았습니다. 같은 요청을 한 번 더 시도해 주세요.');
        return {
          title: title,
          headings: list.map(function (s) { return String(s.heading).trim().replace(/^[Ⅰ-Ⅻ\d]+[.)]?\s+/, ''); }),
          sections: list.map(function (s) { return blocksToParts(s.blocks); })
        };
      });
    }
    // 결과의 흠 점수: 빈 항목은 크게, 머리 행·내용 행이 빠진 표는 작게 센다(0이면 온전함).
    function flaws(result) {
      var n = 0;
      result.sections.forEach(function (parts) {
        if (!parts || !parts.length) { n += 10; return; }
        parts.forEach(function (p) {
          if (p.type === 'table' && (!p.headers.length || !p.rows.length)) n += 1;
        });
      });
      return n;
    }
    // AI가 가끔 항목 하나를 비우거나 표의 머리 행을 빼먹는다. 그럴 때는 한 번만 다시 받아 보고, 흠이 적은 쪽을 쓴다.
    return attempt().then(function (first) {
      if (!flaws(first)) return first;
      return attempt().then(function (second) {
        return flaws(second) < flaws(first) ? second : first;
      }, function () { return first; });
    });
  }

  function partsToPromptText(parts) {
    return (parts || []).map(function (part) {
      if (part.type !== 'table') return part.text;
      var lines = [];
      if (part.intro) lines.push(part.intro);
      lines.push('[표]');
      if (part.headers.length) lines.push('| ' + part.headers.join(' | ') + ' |');
      part.rows.forEach(function (r) { lines.push('| ' + r.join(' | ') + ' |'); });
      lines.push('[표 끝]');
      return lines.join('\n');
    }).join('\n');
  }

  // 피드백 수정: opts.sections = [{heading, parts}], opts.targets = 고칠 항목의 인덱스 배열
  // 반환: { title(전체 수정일 때만), sections: [parts|null, …] } (targets와 같은 순서)
  function modifyDraft(opts) {
    var targets = opts.targets;
    var all = targets.length === opts.sections.length;
    var headings = targets.map(function (i) { return opts.sections[i].heading; });

    var current = opts.sections.map(function (s, i) {
      var mark = targets.indexOf(i) >= 0 ? '' : ' (참고용 — 수정 대상 아님)';
      return '■ ' + s.heading + mark + '\n' + (partsToPromptText(s.parts) || '(내용 없음)');
    }).join('\n\n');

    var prompt = [
      '당신은 공문서 및 학교 계획서 작성 전문가입니다.',
      '아래는 현재 계획서의 내용이고, 그 뒤는 사용자의 수정 요청입니다.',
      '',
      '[현재 계획서]',
      '제목: ' + JSON.stringify(opts.title || ''),
      '',
      current,
      '',
      '[수정 요청]',
      '---',
      opts.feedback,
      '---',
      '',
      '수정 요청을 반영해 아래 [항목 목록]의 본문을 다시 작성해 주세요.',
      '요청과 무관한 부분은 기존 내용을 그대로 유지하고, 요청과 관련된 부분만 고치세요.',
      '기존 내용에 이미 붙어 있는 "가.", "1)", "※" 같은 기호는 text에 옮기지 말고 level/note로 구조만 표현하세요.',
      '현재 내용에 [표]가 있으면, 요청이 표를 없애라는 것이 아닌 한 표로 유지하세요.',
      '',
      '[항목 목록]',
      headings.map(function (h, i) { return (i + 1) + '. ' + h; }).join('\n'),
      '',
      FORMAT_GUIDE,
      all ? '- title에는 제목을 담으세요. 수정 요청이 제목과 무관하면 현재 제목을 그대로 돌려주세요. 줄바꿈도 그대로 유지하세요.' : ''
    ].join('\n');

    return callGemini(opts, prompt, buildSchema(all)).then(function (raw) {
      return {
        title: all ? String(raw.title || '').trim() : null,
        sections: alignSections(headings, raw.sections)
      };
    });
  }

  global.Gemini = {
    DEFAULT_MODEL: DEFAULT_MODEL,
    generateDraft: generateDraft,
    modifyDraft: modifyDraft,
    blocksToParts: blocksToParts,
    maskSchoolNames: maskSchoolNames,
    restoreSchoolName: restoreSchoolName
  };
})(typeof window !== 'undefined' ? window : globalThis);
