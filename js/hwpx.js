// Copyright (c) 2026 KIMYERANG (HWP 계획서 도우미). 무단 복제·배포·수정 금지
//
// HWPX 양식 엔진: 누름틀 없이 양식의 구조(제목 표 / 로마숫자 항목 머리표 / 본문 문단)를
// 직접 읽어 내고, 그 서식을 그대로 복제해 새 내용으로 문서를 다시 조립한다.
//
// 브라우저(DOMParser)와 Node(@xmldom/xmldom) 양쪽에서 돌 수 있도록 기본 DOM API만 쓴다.
(function (global) {
  'use strict';

  var NS = {
    hp: 'http://www.hancom.co.kr/hwpml/2011/paragraph',
    hh: 'http://www.hancom.co.kr/hwpml/2011/head',
    hc: 'http://www.hancom.co.kr/hwpml/2011/core'
  };
  var XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';
  var SECTION_PATH = 'Contents/section0.xml';
  var HEADER_PATH = 'Contents/header.xml';

  var NUMERALS = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ', 'Ⅹ', 'Ⅺ', 'Ⅻ'];
  var ASCII_ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  var NUM_RE = /^([Ⅰ-Ⅻ]|[IVX]{1,4}|\d{1,2})(\.?)$/;
  var PARA_HEAD_RE = /^(\s*)([Ⅰ-Ⅻ])(\s*[.．]?\s*)(\S.*)$/;
  // "1. 목적"처럼 아라비아 숫자로 매긴 문단 항목. 점이 꼭 있어야 한다("1) …"은 본문의 하위 항목).
  var NUM_PARA_HEAD_RE = /^(\s*)(\d{1,2})(\s*[.．]\s*)(\S.*)$/;
  var NUM_HEAD_MAX_LEN = 30;

  // 분석 도중 문단/런에 붙여 두는 임시 표시. 저장 직전에 모두 지운다.
  var MARK_FIELD = 'hgField';
  var MARK_RUN = 'hgFieldRun';

  // ---------------------------------------------------------------- DOM 도우미

  function parseXml(str) {
    return new global.DOMParser().parseFromString(str, 'application/xml');
  }

  function serializeXml(doc) {
    var s = new global.XMLSerializer().serializeToString(doc);
    return XML_DECL + s.replace(/^\s*<\?xml[^>]*\?>\s*/, '');
  }

  function isEl(n, name, ns) {
    return !!n && n.nodeType === 1 && n.localName === name && n.namespaceURI === (ns || NS.hp);
  }

  function kids(el, name, ns) {
    var out = [];
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (isEl(n, name, ns)) out.push(n);
    }
    return out;
  }

  function elementKids(el) {
    var out = [];
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 1) out.push(n);
    }
    return out;
  }

  function descendants(el, name, ns) {
    var list = el.getElementsByTagNameNS(ns || NS.hp, name);
    var out = [];
    for (var i = 0; i < list.length; i++) out.push(list[i]);
    return out;
  }

  function clearChildren(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function hpEl(doc, name, attrs) {
    var el = doc.createElementNS(NS.hp, 'hp:' + name);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) el.setAttribute(k, String(attrs[k]));
      }
    }
    return el;
  }

  function tText(t) {
    var s = '';
    for (var n = t.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 || n.nodeType === 4) s += n.nodeValue;
      else if (n.nodeType === 1) {
        if (n.localName === 'lineBreak') s += '\n';
        else if (n.localName === 'tab') s += ' ';
        else if (n.localName === 'nbSpace' || n.localName === 'fwSpace') s += ' ';
      }
    }
    return s;
  }

  // 문단 바로 아래 런들의 글자만 모은다(표 안 글자는 제외).
  function ownText(p) {
    var s = '';
    kids(p, 'run').forEach(function (run) {
      kids(run, 't').forEach(function (t) { s += tText(t); });
    });
    return s;
  }

  function directTables(p) {
    var out = [];
    kids(p, 'run').forEach(function (run) {
      kids(run, 'tbl').forEach(function (t) { out.push(t); });
    });
    return out;
  }

  // 글자·누름틀 표식·구역 설정 말고 다른 개체(표, 그림 등)가 몇 개 있는지
  function objectCount(p) {
    var c = 0;
    kids(p, 'run').forEach(function (run) {
      elementKids(run).forEach(function (ch) {
        if (['t', 'ctrl', 'secPr'].indexOf(ch.localName) < 0) c++;
      });
    });
    return c;
  }

  function isBlank(p) {
    return ownText(p).trim() === '' && objectCount(p) === 0;
  }

  function tableCells(tbl) {
    var out = [];
    kids(tbl, 'tr').forEach(function (tr) {
      kids(tr, 'tc').forEach(function (tc) { out.push(tc); });
    });
    return out;
  }

  function cellParas(tc) {
    var sl = kids(tc, 'subList')[0];
    return sl ? kids(sl, 'p') : [];
  }

  function cellText(tc) {
    return cellParas(tc).map(ownText).join('\n');
  }

  function cellFieldName(tc) {
    var ps = cellParas(tc);
    for (var i = 0; i < ps.length; i++) {
      var name = ps[i].getAttribute(MARK_FIELD);
      if (name) return name;
    }
    return '';
  }

  function intAttr(el, name) {
    return el ? (parseInt(el.getAttribute(name), 10) || 0) : 0;
  }

  // 글자 폭 어림(전각 1, 반각 0.5). 머리표 폭·표 열 너비 비율 계산용.
  function emWidth(text) {
    var w = 0;
    for (var i = 0; i < text.length; i++) w += text.charCodeAt(i) < 0x2000 ? 0.5 : 1;
    return w;
  }

  function randomId() {
    return String(1000000000 + Math.floor(Math.random() * 1000000000));
  }

  // ---------------------------------------------------------------- 누름틀 걷어내기

  // 누름틀(CLICK_HERE 필드)이 남아 있는 예전 양식도 그대로 쓸 수 있게, 필드 껍데기와
  // 안내 문구("이곳을 마우스로 누르고…")를 지워 보통 문단으로 만든다. 필드가 있던 자리는
  // 표시를 남겨 두어 '어디에 글자를 넣어야 하는지' 판단할 때 쓴다.
  function stripFields(root) {
    descendants(root, 'fieldBegin').forEach(function (begin) {
      var ctrl = begin.parentNode;
      var run = ctrl && ctrl.parentNode;
      var p = run && run.parentNode;
      if (!isEl(ctrl, 'ctrl') || !isEl(run, 'run') || !isEl(p, 'p')) return;
      if (begin.getAttribute('type') !== 'CLICK_HERE') return;

      var guide = '';
      descendants(begin, 'stringParam').forEach(function (sp) {
        if (sp.getAttribute('name') === 'Direction') guide = (sp.textContent || '').trim();
      });

      p.setAttribute(MARK_FIELD, begin.getAttribute('name') || '-');
      var marked = false;
      kids(p, 'run').forEach(function (r) {
        kids(r, 't').forEach(function (t) {
          if (guide && tText(t).trim() === guide) {
            clearChildren(t);
            // 안내 문구는 빨간 기울임 글씨라, 실제 내용이 쓰일 글자 모양(누름틀을 감싼 런의 것)으로 되돌린다
            r.setAttribute('charPrIDRef', run.getAttribute('charPrIDRef'));
            if (!marked) { r.setAttribute(MARK_RUN, '1'); marked = true; }
          }
        });
      });
      run.removeChild(ctrl);
    });

    descendants(root, 'fieldEnd').forEach(function (end) {
      var ctrl = end.parentNode;
      if (isEl(ctrl, 'ctrl') && ctrl.parentNode && elementKids(ctrl).length === 1) {
        ctrl.parentNode.removeChild(ctrl);
      }
    });
  }

  function removeMarks(root) {
    var all = root.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) {
      if (all[i].hasAttribute(MARK_FIELD)) all[i].removeAttribute(MARK_FIELD);
      if (all[i].hasAttribute(MARK_RUN)) all[i].removeAttribute(MARK_RUN);
    }
  }

  // ---------------------------------------------------------------- 구조 분석

  function numeralStyle(sample) {
    var m = NUM_RE.exec(sample) || [];
    var core = m[1] || 'Ⅰ';
    var dot = m[2] || '';
    var list = NUMERALS;
    if (/^\d+$/.test(core)) list = null;
    else if (/^[IVX]+$/.test(core)) list = ASCII_ROMAN;
    return function (index) {
      var v = list ? (list[index] || String(index + 1)) : String(index + 1);
      return v + dot;
    };
  }

  function tableHeading(p) {
    var tbls = directTables(p);
    if (tbls.length !== 1 || ownText(p).trim() !== '') return null;
    var trs = kids(tbls[0], 'tr');
    if (trs.length !== 1) return null;
    var tcs = kids(trs[0], 'tc');
    if (tcs.length < 2) return null;
    var num = cellText(tcs[0]).trim();
    if (!NUM_RE.test(num)) return null;
    var titleCell = tcs[tcs.length - 1];
    var raw = cellText(titleCell);
    var fieldName = cellFieldName(titleCell);
    var title = raw.trim() || (/내용$/.test(fieldName) || fieldName === '-' ? '' : fieldName);
    return { kind: 'table', p: p, tbl: tbls[0], numCell: tcs[0], titleCell: titleCell, numeral: num, title: title, rawTitle: raw };
  }

  function paraHeading(p) {
    if (directTables(p).length) return null;
    var m = PARA_HEAD_RE.exec(ownText(p).split('\n')[0]);
    if (!m) return null;
    return { kind: 'para', p: p, numeral: m[2], lead: m[1], sep: m[3], title: m[4].trim() };
  }

  // "1. 목적 / 2. 방침 / 3. …" 식의 숫자 항목 찾기.
  // 본문 속 번호 목록을 항목으로 잘못 잡지 않도록, 1부터 차례로 이어지는 짧은 줄이 둘 이상이고
  // 그 사이에 본문 문단이 있을 때만 항목으로 본다. 같은 번호가 여러 번 나오면(항목 안의 번호 목록)
  // 문단 모양·글자 모양이 같은 줄끼리 묶어서 1, 2, 3 …으로 이어지는 묶음을 고른다.
  function numericParaHeads(top) {
    var cands = [];
    top.forEach(function (p, i) {
      if (directTables(p).length || objectCount(p)) return;
      var m = NUM_PARA_HEAD_RE.exec(ownText(p).split('\n')[0]);
      if (!m) return;
      var title = m[4].trim();
      if (/^\d/.test(title) || title.length > NUM_HEAD_MAX_LEN) return;   // "3. 1.(월)" 같은 날짜, 긴 문장
      var run = kids(p, 'run')[0];
      cands.push({
        kind: 'para', p: p, index: i, n: parseInt(m[2], 10), numeral: m[2], lead: m[1], sep: m[3], title: title,
        style: p.getAttribute('paraPrIDRef') + '/' + (run ? run.getAttribute('charPrIDRef') : '')
      });
    });

    function inOrder(list) {
      if (list.length < 2) return false;
      for (var i = 0; i < list.length; i++) if (list[i].n !== i + 1) return false;
      // 항목 사이에 본문으로 쓸 문단이 하나라도 있어야 한다
      for (var k = 0; k < list.length; k++) {
        var end = k + 1 < list.length ? list[k + 1].index : top.length;
        if (end - list[k].index > 1) return true;
      }
      return false;
    }

    if (inOrder(cands)) return cands;
    var groups = {};
    var order = [];
    cands.forEach(function (c) {
      if (!groups[c.style]) { groups[c.style] = []; order.push(c.style); }
      groups[c.style].push(c);
    });
    for (var g = 0; g < order.length; g++) {
      if (inOrder(groups[order[g]])) return groups[order[g]];
    }
    return [];
  }

  function findTitle(beforeParas) {
    for (var i = 0; i < beforeParas.length; i++) {
      var tbls = directTables(beforeParas[i]);
      if (!tbls.length) continue;
      var best = null;
      var bestScore = -1;
      tableCells(tbls[0]).forEach(function (tc) {
        var sz = kids(tc, 'cellSz')[0];
        var area = intAttr(sz, 'width') * intAttr(sz, 'height');
        var len = cellText(tc).trim().length + (cellFieldName(tc) ? 1 : 0);
        // 글자가 든 칸이 우선, 모두 비어 있으면 가장 넓은 칸
        var score = len * 1e12 + area;
        if (score > bestScore) { bestScore = score; best = tc; }
      });
      if (best) return { kind: 'cell', cell: best };
    }
    for (var j = 0; j < beforeParas.length; j++) {
      if (ownText(beforeParas[j]).trim() !== '' && objectCount(beforeParas[j]) === 0) {
        // 표 없이 글자로만 쓴 제목: 바로 이어지는 줄(최대 3줄)까지 제목으로 본다 (학교명 줄 + 제목 줄)
        var ps = [];
        for (var k = j; k < beforeParas.length && ps.length < 3; k++) {
          if (ownText(beforeParas[k]).trim() === '' || objectCount(beforeParas[k]) !== 0) break;
          ps.push(beforeParas[k]);
        }
        return { kind: 'para', p: beforeParas[j], ps: ps };
      }
    }
    return null;
  }

  function titleLines(title) {
    if (!title) return [];
    var paras = title.kind === 'cell' ? cellParas(title.cell) : title.ps;
    var lines = [];
    paras.forEach(function (p) {
      ownText(p).split('\n').forEach(function (ln) {
        if (ln.trim()) lines.push(ln.trim());
      });
    });
    return lines;
  }

  function pickPrototypes(sections) {
    var src = null;
    for (var i = 0; i < sections.length; i++) {
      if (sections[i].paras.length) { src = sections[i]; break; }
    }
    if (!src) {
      throw new Error('양식에서 본문을 쓸 문단을 찾지 못했습니다.\n항목 제목 아래에 빈 줄이 한 줄 이상 있어야 합니다.');
    }
    var paras = src.paras;
    var bi = -1;
    for (var a = 0; a < paras.length && bi < 0; a++) {
      if (ownText(paras[a]).trim() !== '' && directTables(paras[a]).length === 0) bi = a;
    }
    for (var b = 0; b < paras.length && bi < 0; b++) {
      if (paras[b].getAttribute(MARK_FIELD)) bi = b;
    }
    if (bi < 0) bi = 0;

    var gap = paras.slice(0, bi);
    if (!gap.every(isBlank)) gap = [];

    var li = bi;
    for (var c = paras.length - 1; c > bi; c--) {
      if (!isBlank(paras[c]) || paras[c].getAttribute(MARK_FIELD)) { li = c; break; }
    }
    var trailing = paras.slice(li + 1).filter(isBlank);

    var body = paras[bi];
    var runs = kids(body, 'run');
    var bestRun = null;
    var bestLen = 0;
    runs.forEach(function (r) {
      var len = kids(r, 't').map(tText).join('').trim().length;
      if (len > bestLen) { bestLen = len; bestRun = r; }
    });
    if (!bestRun) {
      bestRun = runs.filter(function (r) { return r.getAttribute(MARK_RUN); })[0] || runs[0];
    }
    return {
      body: body,
      bodyCharPr: bestRun ? bestRun.getAttribute('charPrIDRef') : '0',
      gap: gap,
      trailing: trailing
    };
  }

  // 양식에 이미 들어 있는 내용 표(2행 이상)의 글자 모양. 새로 그리는 표가 이 글꼴·크기를 따르게 한다.
  // 머리 행보다 내용 행이 표의 본문 글씨이므로 아래쪽 행부터 본다.
  function existingTableCharPr(paras, skipTbl) {
    for (var i = 0; i < paras.length; i++) {
      var tbls = directTables(paras[i]);
      for (var t = 0; t < tbls.length; t++) {
        if (tbls[t] === skipTbl) continue;
        var trs = kids(tbls[t], 'tr');
        if (trs.length < 2) continue;
        for (var r = trs.length - 1; r >= 1; r--) {
          var tcs = kids(trs[r], 'tc');
          for (var c = 0; c < tcs.length; c++) {
            var best = null;
            var bestLen = 0;
            cellParas(tcs[c]).forEach(function (p) {
              kids(p, 'run').forEach(function (run) {
                var len = kids(run, 't').map(tText).join('').trim().length;
                if (len > bestLen) { bestLen = len; best = run; }
              });
            });
            if (best) return best.getAttribute('charPrIDRef');
          }
        }
      }
    }
    return null;
  }

  function pageTextWidth(root) {
    var pagePr = descendants(root, 'pagePr')[0];
    if (!pagePr) return 48190;
    var margin = kids(pagePr, 'margin')[0];
    var w = intAttr(pagePr, 'width') - intAttr(margin, 'left') - intAttr(margin, 'right') - intAttr(margin, 'gutter');
    return w > 10000 ? w : 48190;
  }

  function analyze(doc) {
    var root = doc.documentElement;
    stripFields(root);
    var top = kids(root, 'p');

    var heads = [];
    top.forEach(function (p, i) {
      var h = tableHeading(p);
      if (h) { h.index = i; heads.push(h); }
    });
    if (!heads.length) {
      top.forEach(function (p, i) {
        var h = paraHeading(p);
        if (h) { h.index = i; heads.push(h); }
      });
    }
    if (!heads.length) heads = numericParaHeads(top);
    if (!heads.length) return analyzeFree(root, top);

    var sections = heads.map(function (h, k) {
      var end = k + 1 < heads.length ? heads[k + 1].index : top.length;
      var paras = top.slice(h.index + 1, end);
      var lines = [];
      var objects = 0;
      paras.forEach(function (p) {
        objects += objectCount(p);
        ownText(p).split('\n').forEach(function (ln) {
          if (ln.trim()) lines.push(ln.replace(/\s+$/, ''));
        });
      });
      return { head: h, paras: paras, text: lines.join('\n'), objects: objects };
    });

    var title = findTitle(top.slice(0, heads[0].index));
    var bodyParas = [];
    sections.forEach(function (s) { bodyParas = bodyParas.concat(s.paras); });
    return {
      root: root,
      heads: heads,
      sections: sections,
      tableCharPr: existingTableCharPr(bodyParas, null),
      title: title,
      titleLines: titleLines(title),
      plainHeads: heads[0].kind === 'para',
      numeral: numeralStyle(heads[0].numeral),
      proto: pickPrototypes(sections),
      textWidth: pageTextWidth(root)
    };
  }

  // 항목 머리표가 없는 양식(제목·머리 부분만 있는 양식): 양식 내용은 그대로 두고,
  // 그 아래 빈 줄 자리에 항목과 본문을 새로 써 넣는다.
  function analyzeFree(root, top) {
    if (!top.length) throw new Error('양식에서 문단을 하나도 찾지 못했습니다.');

    var lastSolid = 0;
    top.forEach(function (p, i) {
      if (!isBlank(p) || descendants(p, 'secPr').length) lastSolid = i;
    });
    var blanks = top.slice(lastSolid + 1);
    var body = blanks[0] || top[lastSolid];
    var run = kids(body, 'run')[0];
    var title = findTitle(top.slice(0, lastSolid + 1));

    var existing = 0;
    top.slice(0, lastSolid + 1).forEach(function (p) {
      if (!title || title.kind !== 'para' || title.ps.indexOf(p) < 0) existing += ownText(p).trim().length;
    });

    var titleTbl = null;
    if (title && title.kind === 'cell') {
      for (var n = title.cell; n && !titleTbl; n = n.parentNode) if (isEl(n, 'tbl')) titleTbl = n;
    }

    return {
      root: root,
      free: true,
      tableCharPr: existingTableCharPr(top.slice(0, lastSolid + 1), titleTbl),
      heads: [],
      sections: [],
      tail: blanks,
      existingChars: existing,
      title: title,
      titleLines: titleLines(title),
      numeral: function (index) { return NUMERALS[index] || String(index + 1); },
      proto: { body: body, bodyCharPr: run ? run.getAttribute('charPrIDRef') : '0', gap: [], trailing: [] },
      textWidth: pageTextWidth(root)
    };
  }

  // ---------------------------------------------------------------- 글자 바꿔 넣기

  // 문단의 서식(문단 모양·글자 모양)은 그대로 두고 글자만 바꾼다.
  function setParaText(p, text) {
    var doc = p.ownerDocument;
    kids(p, 'linesegarray').forEach(function (ls) { p.removeChild(ls); });

    var entries = [];
    kids(p, 'run').forEach(function (run) {
      kids(run, 't').forEach(function (t) {
        entries.push({ run: run, t: t, text: tText(t) });
      });
    });

    var main = null;
    var best = 0;
    entries.forEach(function (e) {
      var len = e.text.replace(/\s/g, '').length;
      if (len > best) { best = len; main = e; }
    });
    if (!main) {
      main = entries.filter(function (e) { return e.run.getAttribute(MARK_RUN); })[0] || null;
    }
    if (!main) {
      // 글자가 한 번도 없던 문단: 표·그림이 들어 있지 않은 첫 런에 글자 칸을 만든다
      var runs = kids(p, 'run');
      var run = runs.filter(function (r) { return r.getAttribute(MARK_RUN); })[0] ||
        runs.filter(function (r) { return kids(r, 'tbl').length === 0; })[0];
      if (!run) {
        run = hpEl(doc, 'run', { charPrIDRef: runs[0] ? runs[0].getAttribute('charPrIDRef') : '0' });
        p.appendChild(run);
      }
      var t = kids(run, 't')[0];
      if (!t) { t = hpEl(doc, 't'); run.appendChild(t); }
      main = { run: run, t: t, text: '' };
      entries.push(main);
    }

    // 원래 글자 앞에 두던 들여쓰기용 공백은 유지한다 (예: "  추진 근거")
    var lead = best > 0 ? (/^\s*/.exec(main.text) || [''])[0] : '';
    var seenMain = false;
    entries.forEach(function (e) {
      if (e === main) { seenMain = true; return; }
      if (!seenMain && e.text !== '' && e.text.trim() === '') return;
      clearChildren(e.t);
    });
    clearChildren(main.t);
    main.t.appendChild(doc.createTextNode(lead + text));
  }

  function makeTextPara(proto, charPr, text, paraPr) {
    var doc = proto.ownerDocument;
    var p = proto.cloneNode(false);
    p.setAttribute('pageBreak', '0');
    p.setAttribute('columnBreak', '0');
    if (paraPr != null) p.setAttribute('paraPrIDRef', String(paraPr));
    var run = hpEl(doc, 'run', { charPrIDRef: charPr });
    if (text) {
      var t = hpEl(doc, 't');
      t.appendChild(doc.createTextNode(text.replace(/\t/g, ' ')));
      run.appendChild(t);
    }
    p.appendChild(run);
    return p;
  }

  function cloneBlank(p) {
    var c = p.cloneNode(true);
    kids(c, 'linesegarray').forEach(function (ls) { c.removeChild(ls); });
    c.setAttribute('pageBreak', '0');
    return c;
  }

  // ---------------------------------------------------------------- 항목 머리표

  function makeHeading(a, index, title, keepSecPr) {
    var proto = a.heads[0];
    var p = proto.p.cloneNode(true);
    var numeral = a.numeral(index);

    if (!keepSecPr) {
      // 구역 설정(과 단 설정)은 문서에 한 번만 있어야 한다
      kids(p, 'run').forEach(function (run) {
        kids(run, 'secPr').forEach(function (el) { run.removeChild(el); });
        kids(run, 'ctrl').forEach(function (el) {
          if (kids(el, 'colPr').length) run.removeChild(el);
        });
      });
    }

    if (proto.kind === 'para') {
      setParaText(p, numeral + proto.sep + title);
      return p;
    }

    var tbl = directTables(p)[0];
    tbl.setAttribute('id', randomId());
    var tcs = kids(kids(tbl, 'tr')[0], 'tc');
    var numCell = tcs[0];
    var titleCell = tcs[tcs.length - 1];

    setParaText(cellParas(numCell)[0], numeral);

    var paras = cellParas(titleCell);
    setParaText(paras[0], title);
    for (var i = 1; i < paras.length; i++) paras[i].parentNode.removeChild(paras[i]);

    fitHeadingWidth(a, proto, tbl, titleCell, title);
    return p;
  }

  // 원본 머리표가 '글자 길이에 맞춘 좁은 상자'라면 새 제목 길이에 맞춰 폭을 조절한다.
  // 원본의 (칸 폭 ÷ 글자 폭) 비율을 그대로 써서, 글꼴을 몰라도 어긋나지 않게 한다.
  function fitHeadingWidth(a, proto, tbl, titleCell, title) {
    var sz = kids(tbl, 'sz')[0];
    var csz = kids(titleCell, 'cellSz')[0];
    if (!sz || !csz) return;
    var tblW = intAttr(sz, 'width');
    var cellW = intAttr(csz, 'width');
    var protoEm = emWidth(proto.rawTitle.replace(/\s+$/, ''));
    if (!protoEm || !proto.rawTitle.trim() || tblW >= a.textWidth * 0.9) return;

    var lead = (/^\s*/.exec(proto.rawTitle) || [''])[0];
    var want = Math.round(cellW * emWidth(lead + title) / protoEm * 1.03);
    var maxW = a.textWidth - (tblW - cellW) - 400;
    var newW = Math.max(Math.round(cellW * 0.4), Math.min(want, maxW));
    csz.setAttribute('width', String(newW));
    sz.setAttribute('width', String(tblW + newW - cellW));
  }

  // ---------------------------------------------------------------- 본문 표

  // header.xml에 새 테두리·문단·글자 모양을 추가하는 도구. 각 함수는 새로 만든 모양의 번호를 돌려준다.
  function styleFactory(headerDoc) {
    function container(name) { return descendants(headerDoc.documentElement, name, NS.hh)[0]; }
    function nextId(box, childName) {
      var max = -1;
      kids(box, childName, NS.hh).forEach(function (el) { max = Math.max(max, intAttr(el, 'id')); });
      return max + 1;
    }
    function add(box, el) {
      box.appendChild(el);
      box.setAttribute('itemCnt', String(intAttr(box, 'itemCnt') + 1));
    }
    function hh(name, attrs) {
      var el = headerDoc.createElementNS(NS.hh, 'hh:' + name);
      for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) el.setAttribute(k, attrs[k]);
      return el;
    }
    function byId(box, childName, id) {
      return kids(box, childName, NS.hh).filter(function (el) { return el.getAttribute('id') === String(id); })[0] ||
        kids(box, childName, NS.hh)[0];
    }

    var bfBox = container('borderFills');
    var ppBox = container('paraProperties');
    var cpBox = container('charProperties');

    return {
      // o: { width, color, fill }
      borderFill: function (o) {
        var id = nextId(bfBox, 'borderFill');
        var bf = hh('borderFill', { id: String(id), threeD: '0', shadow: '0', centerLine: 'NONE', breakCellSeparateLine: '0' });
        bf.appendChild(hh('slash', { type: 'NONE', Crooked: '0', isCounter: '0' }));
        bf.appendChild(hh('backSlash', { type: 'NONE', Crooked: '0', isCounter: '0' }));
        ['leftBorder', 'rightBorder', 'topBorder', 'bottomBorder'].forEach(function (side) {
          bf.appendChild(hh(side, { type: 'SOLID', width: o.width || '0.12 mm', color: o.color || '#000000' }));
        });
        if (o.fill) {
          var brush = headerDoc.createElementNS(NS.hc, 'hc:fillBrush');
          var win = headerDoc.createElementNS(NS.hc, 'hc:winBrush');
          win.setAttribute('faceColor', o.fill);
          win.setAttribute('hatchColor', 'none');
          win.setAttribute('alpha', '0');
          brush.appendChild(win);
          bf.appendChild(brush);
        }
        add(bfBox, bf);
        return String(id);
      },
      // o: { align, zero: [여백 이름들], lineSpacing }
      paraPr: function (srcId, o) {
        var id = nextId(ppBox, 'paraPr');
        var pp = byId(ppBox, 'paraPr', srcId).cloneNode(true);
        pp.setAttribute('id', String(id));
        descendants(pp, 'align', NS.hh).forEach(function (el) { el.setAttribute('horizontal', o.align); });
        descendants(pp, 'heading', NS.hh).forEach(function (el) { el.setAttribute('type', 'NONE'); });
        (o.zero || []).forEach(function (name) {
          descendants(pp, name, NS.hc).forEach(function (el) { el.setAttribute('value', '0'); });
        });
        if (o.lineSpacing) {
          descendants(pp, 'lineSpacing', NS.hh).forEach(function (el) {
            el.setAttribute('type', 'PERCENT');
            el.setAttribute('value', String(o.lineSpacing));
          });
        }
        add(ppBox, pp);
        return String(id);
      },
      // o: { bold, height, color }
      charPr: function (srcId, o) {
        var id = nextId(cpBox, 'charPr');
        var cp = byId(cpBox, 'charPr', srcId).cloneNode(true);
        cp.setAttribute('id', String(id));
        if (o.height) cp.setAttribute('height', String(o.height));
        if (o.color) cp.setAttribute('textColor', o.color);
        if (o.bold && !kids(cp, 'bold', NS.hh).length) {
          cp.insertBefore(hh('bold', {}), kids(cp, 'underline', NS.hh)[0] || null);
        }
        add(cpBox, cp);
        return String(id);
      },
      charHeight: function (id) { return intAttr(byId(cpBox, 'charPr', id), 'height') || 1200; },
      // 테두리/배경 모양의 채움색(#RRGGBB). 채움이 없으면 null
      fillColor: function (id) {
        var bf = kids(bfBox, 'borderFill', NS.hh).filter(function (el) { return el.getAttribute('id') === String(id); })[0];
        var brush = bf ? descendants(bf, 'winBrush', NS.hc)[0] : null;
        var color = brush ? String(brush.getAttribute('faceColor') || '') : '';
        return /^#[0-9a-fA-F]{6}$/.test(color) ? color : null;
      }
    };
  }

  var ALL_MARGINS = ['intent', 'left', 'right', 'prev', 'next'];

  // 진한 색을 흰색에 섞어 표 머리 행에 깔 옅은 색으로 만든다. 원래 옅은 색이면 쓰지 않는다(null).
  function tintOf(color) {
    if (!color) return null;
    var rgb = [1, 3, 5].map(function (i) { return parseInt(color.substr(i, 2), 16); });
    var lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    if (lum > 170) return null;
    return '#' + rgb.map(function (v) {
      var m = Math.round(v * 0.13 + 255 * 0.87);
      return (m < 16 ? '0' : '') + m.toString(16).toUpperCase();
    }).join('');
  }

  // 본문 표에 쓸 모양.
  // 글자: 양식에 표가 이미 있으면 그 표의 글자 모양(tableCharPr)을 따르고, 없으면 본문 글꼴에 크기만 1pt 작게.
  // 머리 행 색: 양식의 항목 머리표 색(accent)을 옅게 깐다. 알 수 없으면 옅은 파랑.
  function tableStyles(f, bodyParaPr, bodyCharPr, tableCharPr, accent) {
    var cp = tableCharPr != null
      ? String(tableCharPr)
      : f.charPr(bodyCharPr, { height: Math.max(900, f.charHeight(bodyCharPr) - 100) });
    return {
      bfBody: f.borderFill({}),
      bfHead: f.borderFill({ fill: tintOf(accent) || '#E8EEF7' }),
      bfTotal: f.borderFill({ fill: '#F4F6F9' }),
      ppLeft: f.paraPr(bodyParaPr, { align: 'LEFT', zero: ALL_MARGINS, lineSpacing: 130 }),
      ppCenter: f.paraPr(bodyParaPr, { align: 'CENTER', zero: ALL_MARGINS, lineSpacing: 130 }),
      ppRight: f.paraPr(bodyParaPr, { align: 'RIGHT', zero: ALL_MARGINS, lineSpacing: 130 }),
      cpBold: f.charPr(cp, { bold: true }),
      cpBody: cp,
      fontHeight: f.charHeight(cp)
    };
  }

  // 항목 머리표가 없는 양식에서 쓸 본문·항목 제목 모양.
  // 본뜰 빈 줄이 가운데 정렬이거나 제목용 큰 글씨일 수 있어, 정렬과 크기는 본문답게 바로잡는다.
  function freeStyles(f, srcParaPr, srcCharPr) {
    var h = f.charHeight(srcCharPr);
    var bodyH = h >= 1000 && h <= 1500 ? h : 1200;
    var cpBody = f.charPr(srcCharPr, { height: bodyH, color: '#000000' });
    return {
      ppBody: f.paraPr(srcParaPr, { align: 'JUSTIFY', zero: ['intent', 'left', 'right'], lineSpacing: 160 }),
      ppHead: f.paraPr(srcParaPr, { align: 'LEFT', zero: ALL_MARGINS, lineSpacing: 160 }),
      ppCenter: f.paraPr(srcParaPr, { align: 'CENTER', zero: ALL_MARGINS, lineSpacing: 130 }),
      cpBody: cpBody,
      cpHead: f.charPr(cpBody, { bold: true, height: bodyH + 200 }),
      cpNum: f.charPr(cpBody, { bold: true, height: bodyH + 200, color: '#FFFFFF' }),
      bfNum: f.borderFill({ width: '0.4 mm', color: '#1F4E79', fill: '#1F4E79' }),
      bfTitle: f.borderFill({ width: '0.4 mm', color: '#1F4E79' }),
      headHeight: bodyH + 200
    };
  }

  function makeCell(a, o) {
    var doc = a.proto.body.ownerDocument;
    var tc = hpEl(doc, 'tc', {
      name: '', header: o.header ? '1' : '0', hasMargin: '0', protect: '0', editable: '0', dirty: '0',
      borderFillIDRef: o.borderFill
    });
    var sub = hpEl(doc, 'subList', {
      id: '', textDirection: 'HORIZONTAL', lineWrap: 'BREAK', vertAlign: 'CENTER', linkListIDRef: '0',
      linkListNextIDRef: '0', textWidth: '0', textHeight: '0', hasTextRef: '0', hasNumRef: '0'
    });
    String(o.text == null ? '' : o.text).split('\n').forEach(function (ln) {
      sub.appendChild(makeTextPara(a.proto.body, o.charPr, o.keepSpace ? ln : ln.trim(), o.paraPr));
    });
    tc.appendChild(sub);
    tc.appendChild(hpEl(doc, 'cellAddr', { colAddr: o.col, rowAddr: o.row }));
    var rowSpan = o.rowSpan || 1;
    tc.appendChild(hpEl(doc, 'cellSpan', { colSpan: '1', rowSpan: rowSpan }));
    tc.appendChild(hpEl(doc, 'cellSz', { width: o.width, height: o.height * rowSpan }));
    tc.appendChild(hpEl(doc, 'cellMargin', { left: '510', right: '510', top: '141', bottom: '141' }));
    return tc;
  }

  // 표를 글자처럼 취급해 담는 문단
  function wrapTable(a, tbl, paraPr, charPr) {
    var doc = a.proto.body.ownerDocument;
    var p = a.proto.body.cloneNode(false);
    p.setAttribute('pageBreak', '0');
    p.setAttribute('columnBreak', '0');
    p.setAttribute('paraPrIDRef', paraPr);
    var run = hpEl(doc, 'run', { charPrIDRef: charPr });
    run.appendChild(tbl);
    run.appendChild(hpEl(doc, 't'));
    p.appendChild(run);
    return p;
  }

  function makeTableEl(a, o) {
    var doc = a.proto.body.ownerDocument;
    var tbl = hpEl(doc, 'tbl', {
      id: randomId(), zOrder: '0', numberingType: 'TABLE', textWrap: 'TOP_AND_BOTTOM', textFlow: 'BOTH_SIDES',
      lock: '0', dropcapstyle: 'None', pageBreak: 'CELL', repeatHeader: o.repeatHeader ? '1' : '0',
      rowCnt: o.rows, colCnt: o.cols, cellSpacing: '0', borderFillIDRef: o.borderFill, noAdjust: '0'
    });
    tbl.appendChild(hpEl(doc, 'sz', { width: o.width, widthRelTo: 'ABSOLUTE', height: o.height, heightRelTo: 'ABSOLUTE', protect: '0' }));
    tbl.appendChild(hpEl(doc, 'pos', {
      treatAsChar: '1', affectLSpacing: '0', flowWithText: '0', allowOverlap: '0', holdAnchorAndSO: '0',
      vertRelTo: 'PARA', horzRelTo: 'COLUMN', vertAlign: 'TOP', horzAlign: 'LEFT', vertOffset: '0', horzOffset: '0'
    }));
    tbl.appendChild(hpEl(doc, 'outMargin', { left: '0', right: '0', top: '0', bottom: '0' }));
    tbl.appendChild(hpEl(doc, 'inMargin', { left: '510', right: '510', top: '141', bottom: '141' }));
    return tbl;
  }

  // 머리표 견본이 없는 양식의 항목 제목. style: 'box'(번호 칸 + 제목 칸) 또는 'plain'(굵은 글씨 한 줄)
  function makeFreeHeading(a, fs, index, title, style) {
    var numeral = a.numeral(index);
    if (style !== 'box') {
      return makeTextPara(a.proto.body, fs.cpHead, numeral + '. ' + title, fs.ppHead);
    }
    var doc = a.proto.body.ownerDocument;
    var rowH = Math.round(fs.headHeight * 1.3) + 420;
    var numW = Math.round(fs.headHeight * 2.4);
    var titleW = Math.round((emWidth(title) + 2.5) * fs.headHeight * 1.08) + 1020;
    titleW = Math.max(numW * 3, Math.min(titleW, a.textWidth - numW));
    var tbl = makeTableEl(a, { rows: 1, cols: 2, width: numW + titleW, height: rowH, borderFill: fs.bfTitle });
    var tr = hpEl(doc, 'tr');
    tr.appendChild(makeCell(a, { text: numeral, row: 0, col: 0, width: numW, height: rowH, borderFill: fs.bfNum, charPr: fs.cpNum, paraPr: fs.ppCenter }));
    tr.appendChild(makeCell(a, { text: ' ' + title, keepSpace: true, row: 0, col: 1, width: titleW, height: rowH, borderFill: fs.bfTitle, charPr: fs.cpHead, paraPr: fs.ppHead }));
    tbl.appendChild(tr);
    return wrapTable(a, tbl, fs.ppHead, fs.cpBody);
  }

  var TOTAL_ROW_RE = /^(합 ?계|총 ?계|소 ?계|계|총 ?액|총 ?합|합 ?산)$/;
  var NUMBER_CELL_RE = /^[-+]?[\d,]+(\.\d+)?\s*(원|천원|만원|백만원|명|개|회|시간|차시|권|대|부|건|%)?$/;
  var MONEY_HEAD_RE = /금액|예산|단가|비용|소요액|산출액|합계|소계|액$/;

  function makeTablePara(a, spec, st) {
    var doc = a.proto.body.ownerDocument;
    var headers = spec.headers || [];
    var rows = (headers.length ? [headers] : []).concat(spec.rows || []);
    var nCols = 1;
    rows.forEach(function (r) { nCols = Math.max(nCols, r.length); });

    // 열 너비: 짧은 열(날짜·시간·비고 등)은 한 줄에 들어갈 만큼 먼저 확보하고,
    // 남는 폭을 긴 열들이 글자 수에 비례해 나눠 갖는다.
    var tableW = a.textWidth;
    var em = st.fontHeight;
    function cellEm(text) {
      var longest = 0;
      String(text == null ? '' : text).split('\n').forEach(function (ln) {
        var w = 0;
        for (var i = 0; i < ln.length; i++) w += ln.charCodeAt(i) < 0x2000 ? 0.62 : 1;
        longest = Math.max(longest, w);
      });
      return longest;
    }
    var natural = [];
    for (var c = 0; c < nCols; c++) {
      var w = 2;
      rows.forEach(function (r) { w = Math.max(w, cellEm(r[c])); });
      natural.push(w);
    }
    var need = natural.map(function (w) { return Math.round(w * em * 1.05) + 1300; });
    var sum = need.reduce(function (s, v) { return s + v; }, 0);
    var widths;
    if (sum <= tableW) {
      widths = need.map(function (v) { return Math.floor(v * tableW / sum); });
    } else {
      var isShort = natural.map(function (w) { return w <= 9; });
      var fixed = 0;
      var longSum = 0;
      need.forEach(function (v, i) { if (isShort[i]) fixed += v; else longSum += Math.min(v, tableW); });
      if (!longSum || fixed > tableW * 0.6) {
        widths = need.map(function (v) { return Math.floor(v * tableW / sum); });
      } else {
        widths = need.map(function (v, i) {
          return isShort[i] ? v : Math.floor(Math.min(v, tableW) * (tableW - fixed) / longSum);
        });
      }
    }
    widths[nCols - 1] += tableW - widths.reduce(function (s, v) { return s + v; }, 0);

    var rowH = Math.round(st.fontHeight * 1.3) + 282;
    var first = headers.length ? 1 : 0;   // 내용 행이 시작하는 줄

    function flat(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
    function isTotal(row) { return TOTAL_ROW_RE.test(flat(row[0])); }

    // 열 정렬: 금액 열은 오른쪽, 짧은 열(날짜·시간·구분 등)은 가운데, 긴 설명 열은 왼쪽
    var aligns = [];
    for (var ac = 0; ac < nCols; ac++) {
      var filled = 0;
      var numeric = 0;
      var won = 0;
      for (var ar = first; ar < rows.length; ar++) {
        var v = flat(rows[ar][ac]);
        if (!v) continue;
        filled += 1;
        if (NUMBER_CELL_RE.test(v)) numeric += 1;
        if (/원$/.test(v)) won += 1;
      }
      var money = filled > 0 && numeric / filled >= 0.7 &&
        (MONEY_HEAD_RE.test(flat(headers[ac])) || won / filled >= 0.5);
      aligns.push(money ? 'RIGHT' : (natural[ac] <= 9 ? 'CENTER' : 'LEFT'));
    }

    // 첫 열에 같은 값이 이어지면 한 칸으로 합친다 (예: "1일차"가 세 줄 반복)
    var span = rows.map(function () { return 1; });
    if (nCols >= 2) {
      var anchor = -1;
      for (var mr = first; mr < rows.length; mr++) {
        var cur = flat(rows[mr][0]);
        if (anchor >= 0 && cur && !isTotal(rows[mr]) && cur === flat(rows[anchor][0])) {
          span[anchor] += 1;
          span[mr] = 0;
        } else {
          anchor = cur && !isTotal(rows[mr]) ? mr : -1;
        }
      }
    }

    var tbl = makeTableEl(a, {
      rows: rows.length, cols: nCols, width: tableW, height: rowH * rows.length,
      borderFill: st.bfBody, repeatHeader: headers.length > 0
    });
    var paraOf = { LEFT: st.ppLeft, CENTER: st.ppCenter, RIGHT: st.ppRight };
    rows.forEach(function (row, r) {
      var isHead = headers.length > 0 && r === 0;
      var total = !isHead && isTotal(row);   // 합계 행은 굵게, 옅은 바탕으로 구분
      var tr = hpEl(doc, 'tr');
      for (var col = 0; col < nCols; col++) {
        if (col === 0 && span[r] === 0) continue;   // 위 칸에 합쳐진 자리
        tr.appendChild(makeCell(a, {
          text: row[col], row: r, col: col, width: widths[col], height: rowH, header: isHead,
          rowSpan: col === 0 ? span[r] : 1,
          borderFill: isHead ? st.bfHead : (total ? st.bfTotal : st.bfBody),
          charPr: isHead || total ? st.cpBold : st.cpBody,
          paraPr: isHead || (total && col === 0) ? st.ppCenter : paraOf[aligns[col]]
        }));
      }
      tbl.appendChild(tr);
    });
    return wrapTable(a, tbl, st.ppLeft, st.cpBody);
  }

  // ---------------------------------------------------------------- 문서 조립

  function setTitle(a, titleText) {
    if (!a.title) return;
    var lines = String(titleText || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!lines.length) lines = [''];

    if (a.title.kind === 'para') {
      // 양식의 제목 줄 수에 맞춰 뒤에서부터 채운다(마지막 줄이 보통 큰 제목). 남는 줄은 첫 줄에 합친다.
      var ps = a.title.ps;
      var extra = lines.length - ps.length;
      ps.forEach(function (p, i) {
        var li = i + extra;
        if (i === 0 && extra > 0) setParaText(p, lines.slice(0, extra + 1).join(' '));
        else setParaText(p, li >= 0 ? lines[li] : '');
      });
      return;
    }
    var paras = cellParas(a.title.cell);
    if (!paras.length) return;
    var parent = paras[0].parentNode;
    var fresh = lines.map(function (ln, i) {
      var c = paras[Math.min(i, paras.length - 1)].cloneNode(true);
      setParaText(c, ln);
      return c;
    });
    paras.forEach(function (p) { parent.removeChild(p); });
    fresh.forEach(function (p) { parent.appendChild(p); });
  }

  function hasTables(model) {
    return model.sections.some(function (s) {
      return (s.parts || []).some(function (part) { return part.type === 'table'; });
    });
  }

  function buildSectionXml(sectionXml, headerXml, model) {
    if (!model.sections.length) throw new Error('항목이 하나도 없습니다. 최소 한 항목은 남겨 주세요.');

    var doc = parseXml(sectionXml);
    var a = analyze(doc);
    var root = a.root;

    var headerOut = headerXml;
    var st = null;
    var fs = null;
    if (a.free || hasTables(model)) {
      var headerDoc = parseXml(headerXml);
      var factory = styleFactory(headerDoc);
      if (a.free) {
        fs = freeStyles(factory, a.proto.body.getAttribute('paraPrIDRef'), a.proto.bodyCharPr);
        // 본문은 양식의 빈 줄을 본뜨되, 새로 만든 본문 모양을 쓰게 한다
        var bodyProto = a.proto.body.cloneNode(false);
        bodyProto.setAttribute('paraPrIDRef', fs.ppBody);
        a.proto.body = bodyProto;
        a.proto.bodyCharPr = fs.cpBody;
      }
      if (hasTables(model)) {
        var accent = null;
        if (a.free) accent = model.headingStyle === 'box' ? '#1F4E79' : null;
        else if (a.heads[0].kind === 'table') accent = factory.fillColor(a.heads[0].numCell.getAttribute('borderFillIDRef'));
        st = tableStyles(factory, a.proto.body.getAttribute('paraPrIDRef'), a.proto.bodyCharPr, a.tableCharPr, accent);
      }
      headerOut = serializeXml(headerDoc);
    }

    setTitle(a, model.title);

    // 첫 항목 머리표부터 문서 끝까지를 걷어내고 새 항목들로 다시 채운다.
    // (원본 노드는 복제 원본으로 계속 쓰이므로 떼어 내기만 한다.)
    var tail = [];
    var firstHasSecPr = false;
    if (a.free) {
      tail = a.tail;
    } else {
      for (var n = a.heads[0].p; n; n = n.nextSibling) tail.push(n);
      firstHasSecPr = descendants(a.heads[0].p, 'secPr').length > 0;
    }
    tail.forEach(function (node) { root.removeChild(node); });
    // 머리 부분과 첫 항목 사이에 원래 있던 빈 줄 한 줄은 남긴다
    if (a.free && tail.length) root.appendChild(makeTextPara(a.proto.body, a.proto.bodyCharPr, ''));

    var plain = [];
    if (model.title) plain.push(model.title);

    model.sections.forEach(function (sec, idx) {
      root.appendChild(a.free
        ? makeFreeHeading(a, fs, idx, sec.heading, model.headingStyle)
        : makeHeading(a, idx, sec.heading, firstHasSecPr && idx === 0));
      plain.push(a.numeral(idx) + ' ' + sec.heading);

      a.proto.gap.forEach(function (g) { root.appendChild(cloneBlank(g)); });

      var wrote = false;
      (sec.parts || []).forEach(function (part) {
        if (part.type === 'table') {
          var rows = (part.rows || []).filter(function (r) { return r && r.length; });
          if (!(part.headers || []).length && !rows.length) return;
          if (part.intro && part.intro.trim()) {
            root.appendChild(makeTextPara(a.proto.body, a.proto.bodyCharPr, part.intro.trim()));
            plain.push(part.intro.trim());
          }
          root.appendChild(makeTablePara(a, { headers: part.headers || [], rows: rows }, st));
          wrote = true;
          return;
        }
        String(part.text || '').replace(/\r/g, '').split('\n').forEach(function (line) {
          var ln = line.replace(/\s+$/, '');
          if (!ln) return;
          root.appendChild(makeTextPara(a.proto.body, a.proto.bodyCharPr, ln));
          plain.push(ln);
          wrote = true;
        });
      });
      if (!wrote) root.appendChild(makeTextPara(a.proto.body, a.proto.bodyCharPr, ''));

      if (idx < model.sections.length - 1) {
        if (a.proto.trailing.length) {
          a.proto.trailing.forEach(function (t) { root.appendChild(cloneBlank(t)); });
        } else {
          root.appendChild(makeTextPara(a.proto.body, a.proto.bodyCharPr, ''));
        }
      }
    });

    // 글자가 바뀌면 줄 배치 캐시가 모두 어긋나므로 통째로 지운다(한글이 열 때 다시 계산한다)
    descendants(root, 'linesegarray').forEach(function (ls) { ls.parentNode.removeChild(ls); });
    removeMarks(root);

    return { section: serializeXml(doc), header: headerOut, plainText: plain.join('\r\n') };
  }

  // ---------------------------------------------------------------- 파일 입출력

  function isZip(bytes) {
    return bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4B;
  }

  function isOldHwp(bytes) {
    return bytes.length > 7 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0;
  }

  // 양식 파일(ArrayBuffer/Uint8Array)을 읽어 구조 정보를 돌려준다.
  function loadTemplate(data) {
    var bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (isOldHwp(bytes)) {
      return Promise.reject(new Error(
        '이 파일은 예전 형식(.hwp)입니다.\n\n' +
        '한글에서 양식을 연 뒤 [파일] → [다른 이름으로 저장하기]에서\n' +
        '파일 형식을 「한글 표준 문서 (*.hwpx)」로 바꿔 저장한 다음, 그 파일을 올려 주세요.'
      ));
    }
    if (!isZip(bytes)) {
      return Promise.reject(new Error('한글 표준 문서(.hwpx) 파일이 아닙니다.'));
    }
    return global.JSZip.loadAsync(bytes).then(function (zip) {
      var sectionFile = zip.file(SECTION_PATH);
      var headerFile = zip.file(HEADER_PATH);
      if (!sectionFile || !headerFile) throw new Error('한글 표준 문서(.hwpx) 구조가 아닙니다. (본문을 찾을 수 없음)');
      return Promise.all([sectionFile.async('string'), headerFile.async('string')]).then(function (xml) {
        var a = analyze(parseXml(xml[0]));
        var objects = 0;
        a.sections.forEach(function (s) { objects += s.objects; });
        return {
          bytes: bytes,
          sectionXml: xml[0],
          headerXml: xml[1],
          info: {
            free: !!a.free,
            existingChars: a.existingChars || 0,
            titleLines: a.titleLines,
            hasTitle: !!a.title,
            // 항목을 더 추가해도 양식과 같은 번호 모양이 이어지도록 넉넉히 만들어 둔다
            numerals: NUMERAL_SLOTS.map(function (_s, i) { return a.numeral(i); }),
            plainHeads: !!a.plainHeads,
            sections: a.sections.map(function (s) { return { heading: s.head.title, text: s.text }; }),
            droppedObjects: objects
          }
        };
      });
    });
  }

  // 새 내용으로 HWPX 파일(Uint8Array)을 만든다.
  function buildDocument(template, model) {
    var built = buildSectionXml(template.sectionXml, template.headerXml, model);
    return global.JSZip.loadAsync(template.bytes).then(function (src) {
      var out = new global.JSZip();
      var names = Object.keys(src.files).filter(function (n) { return !src.files[n].dir; });
      // mimetype은 반드시 맨 앞에, 압축하지 않은 채로 들어가야 한다
      names.sort(function (x, y) { return (y === 'mimetype') - (x === 'mimetype'); });
      return names.reduce(function (chain, name) {
        return chain.then(function () {
          if (name === SECTION_PATH) return built.section;
          if (name === HEADER_PATH) return built.header;
          if (name === 'Preview/PrvText.txt') return built.plainText;
          return src.files[name].async('uint8array');
        }).then(function (content) {
          out.file(name, content, { compression: name === 'mimetype' ? 'STORE' : 'DEFLATE', createFolders: false });
        });
      }, Promise.resolve()).then(function () {
        return out.generateAsync({ type: 'uint8array', mimeType: 'application/hwp+zip' });
      });
    });
  }

  var NUMERAL_SLOTS = [];
  for (var slot = 0; slot < 30; slot++) NUMERAL_SLOTS.push(slot);

  function numeralAt(index) {
    return NUMERALS[index] || String(index + 1);
  }

  global.Hwpx = {
    loadTemplate: loadTemplate,
    buildDocument: buildDocument,
    buildSectionXml: buildSectionXml,
    numeralAt: numeralAt
  };
})(typeof window !== 'undefined' ? window : globalThis);
