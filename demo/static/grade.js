/* Deterministic grader for the static demo. Keep this in lockstep with demo/grade.py.
   tests/test_demo.py fails if a canned round grades differently in Python and here. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RedPenGrade = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const RECALL_HIGH = 0.34;
  const RECALL_PARTIAL = 0.17;
  const FIX_HIGH = 0.40;
  const FIX_PARTIAL = 0.18;
  const LEVELS = { 0: "Clean", 1: "Subtle", 2: "Minor", 3: "Mixed", 4: "Nonsense" };
  const ZH_LEVELS = { 0: "无错", 1: "隐蔽", 2: "轻微", 3: "混杂", 4: "胡来" };
  const STEP_LINE = /^\s*\**\s*(?:step|步骤|第)\s*(\d+)\s*步?[*:.)：:\s\-]*\s*(.*)$/i;
  const WRONG_LINE = /^\s*\**\s*(?:what(?:'s|’s| is)\s+wrong|错误|错在哪里|错在|问题)\s*\**\s*[:：]?\s*(.*)$/i;
  const FIX_LINE = /^\s*\**\s*(?:fix|改正|修正|正确做法)\s*\**\s*[:：]?\s*(.*)$/i;
  const CLEAN_CLAIM = /(?:\bno errors found\b|未发现错误|没有发现错误|没有错误|无错误)/i;
  const SPLIT_FIX = /(?:\bfix\s*:|改正\s*[:：]|修正\s*[:：])\s*/i;
  const FRAC = /\\(?:d|t)?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g;
  const CJK = /[\u4e00-\u9fff]/;

  let LEX = null;

  function init(lexicon) {
    LEX = {
      stopwords: new Set(lexicon.stopwords),
      keep_short: new Set(lexicon.keep_short),
      cues: lexicon.cues,
      math_equivalences: lexicon.math_equivalences || [],
    };
  }

  function lex() {
    if (!LEX) throw new Error("Call RedPenGrade.init with grade_lexicon.json first.");
    return LEX;
  }

  function stem(word) {
    const suffixes = ["tion", "ing", "ed", "es", "ly", "s"];
    for (const suffix of suffixes) {
      if (word.endsWith(suffix) && word.length - suffix.length >= 4) {
        return word.slice(0, -suffix.length);
      }
    }
    return word;
  }

  function separateNumbers(text) {
    const parts = text.split(/(\d+\/\d+)/);
    return parts.map((part, index) => (
      index % 2 === 1 ? ` ${part} ` : part.replace(/\d+/g, (match) => ` ${match} `)
    )).join("");
  }

  function normalize(text) {
    let out = String(text).toLowerCase().replaceAll("≠", " neq ");
    FRAC.lastIndex = 0;
    out = out.replace(FRAC, (_, a, b) => ` ${a}/${b} `);
    out = out.replaceAll("\\", " ");
    out = out.replace(/[{}$]/g, " ");
    out = out.replaceAll("^", " ").replaceAll("_", " ");
    out = out.replace(/[^a-z0-9/+.\-]+/g, " ");
    out = out.replace(/(^|[^a-z0-9])-(?=[a-z])/g, "$1- ");
    out = separateNumbers(out);
    return out.replace(/\s+/g, " ").trim();
  }

  function tokens(text) {
    const lexicon = lex();
    const found = new Set();
    for (const part of normalize(text).split(" ")) {
      if (!part) continue;
      if (/^\d+\/\d+$/.test(part)) {
        found.add(part);
        for (const piece of part.match(/\d+/g)) found.add(piece);
        continue;
      }
      if (/^\d+$/.test(part)) {
        found.add(part);
        continue;
      }
      if (!/^[a-z][a-z\-]*$/.test(part)) continue;
      if (part.length < 3 && !lexicon.keep_short.has(part)) continue;
      if (lexicon.stopwords.has(part)) continue;
      const word = part.length >= 3 ? stem(part) : part;
      if (!word || lexicon.stopwords.has(word)) continue;
      found.add(word);
    }
    for (const gram of cjkBigrams(text)) found.add(gram);
    return found;
  }

  function cjkBigrams(text) {
    const chars = String(text || "").match(/[\u4e00-\u9fff]/g) || [];
    const grams = new Set();
    for (let i = 0; i < chars.length - 1; i += 1) grams.add(chars[i] + chars[i + 1]);
    return grams;
  }

  function cueHits(text, category) {
    const norm = normalize(text);
    const folded = String(text).toLowerCase();
    const cues = lex().cues[category] || [];
    let hits = 0;
    for (const cue of cues) {
      if (!cue) continue;
      if (CJK.test(cue)) {
        if (folded.includes(cue.toLowerCase())) hits += 1;
      } else if (norm.includes(cue)) hits += 1;
    }
    return hits;
  }

  function recall(student, reference) {
    if (!reference.size) return 0;
    let shared = 0;
    for (const token of student) if (reference.has(token)) shared += 1;
    return shared / reference.size;
  }

  function signal(text, error) {
    return [recall(tokens(text), tokens(error.why_wrong)), cueHits(text, error.category)];
  }

  function isStrong(score, cues) {
    return cues >= 2 || score >= RECALL_HIGH || (cues >= 1 && score >= 0.20);
  }

  function diagnosisScore(text, error) {
    const [score, cues] = signal(text, error);
    if (cues >= 2 || score >= RECALL_HIGH) return 1;
    if (cues >= 1 || score >= RECALL_PARTIAL) return 0.5;
    return 0;
  }

  function longestCommonRun(left, right) {
    let best = 0;
    for (let i = 0; i < left.length; i += 1) {
      for (let j = 0; j < right.length; j += 1) {
        let k = 0;
        while (i + k < left.length && j + k < right.length && left[i + k] === right[j + k]) k += 1;
        if (k > best) best = k;
      }
    }
    return best;
  }

  function numberSet(text) {
    return new Set(String(text).match(/-?\d+/g) || []);
  }

  function isSubset(small, big) {
    for (const item of small) if (!big.has(item)) return false;
    return true;
  }

  function intersects(left, right) {
    for (const item of left) if (right.has(item)) return true;
    return false;
  }

  function mathForm(text) {
    FRAC.lastIndex = 0;
    return String(text).toLowerCase().replace(/\\[()\[\]]/g, '').replace(FRAC, '($1)/($2)')
      .replace(/\\(?:left|right)/g, '').replace(/\\(?:cdot|times)/g, '*')
      .replace(/\\(cos|sin)/g, '$1').replace(/\\in/g, '∈')
      .replace(/\*\*/g, '^').replace(/²/g, '^2').replace(/−/g, '-').replace(/×/g, '*').replace(/[\s${}\\]/g, '');
  }
  function equivalentFix(text, original) {
    const student = mathForm(text);
    const refs = [...original.matchAll(/\\\((.*?)\\\)|\\\[(.*?)\\\]|\$([^$]+)\$/gs)]
      .map(m => mathForm(m[1] || m[2] || m[3] || ""));
    return lex().math_equivalences.some(group => {
      const forms = new Set(group.map(mathForm));
      return forms.has(student) && refs.some(ref => forms.has(ref) || forms.has(ref.split('=').pop()));
    });
  }

  function fixScore(text, error) {
    if (equivalentFix(text, error.original)) return 1;
    const score = recall(tokens(text), tokens(error.original));
    let value = 0;
    if (score >= FIX_HIGH) value = 1;
    else if (score >= FIX_PARTIAL) value = 0.5;
    const run = longestCommonRun(
      normalize(text).split(" ").filter(Boolean),
      normalize(error.original).split(" ").filter(Boolean),
    );
    if (run >= 7) value = 1;
    else if (run >= 4) value = Math.max(value, 0.5);
    const missing = numberSet(error.original);
    for (const item of numberSet(error.corrupted)) missing.delete(item);
    const studentNums = numberSet(text);
    if (missing.size && isSubset(missing, studentNums)) return 1;
    if (intersects(missing, studentNums)) return Math.max(value, 0.5);
    return value;
  }

  function onlyCleanClaim(body) {
    if (!CLEAN_CLAIM.test(body)) return false;
    if (/\bstep\s*\d+/i.test(body)) return false;
    if (/(?:步骤|第)\s*\d+/.test(body)) return false;
    const stripped = body.replace(/(?:\bno errors found\b|未发现错误|没有发现错误|没有错误|无错误)/gi, " ")
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
      .trim();
    return stripped === "";
  }

  function stripEdges(text) {
    return text.replace(/^[ .;]+|[ .;]+$/g, "");
  }

  function splitFix(rest) {
    const match = SPLIT_FIX.exec(rest);
    if (!match) return [rest];
    return [rest.slice(0, match.index), rest.slice(match.index + match[0].length)];
  }

  function parseFindings(text) {
    const lines = String(text).split(/\r?\n/).filter((line) => !/^\s*#/.test(line));
    const body = lines.join("\n").trim();
    if (!body || onlyCleanClaim(body)) return { clean_claim: true, items: [] };
    const items = [];
    let current = null;
    let field = "wrong";

    function flush() {
      if (!current) return;
      const content = `${current.wrong}${current.fix}${current.raw}`.trim();
      if (content || current.step !== null) items.push(current);
      current = null;
    }

    for (const line of lines) {
      const stepMatch = STEP_LINE.exec(line);
      if (stepMatch) {
        flush();
        const rest = stepMatch[2].trim();
        current = { step: Number(stepMatch[1]), wrong: "", fix: "", raw: "" };
        field = "wrong";
        if (rest) {
          const pieces = splitFix(rest);
          current.wrong = stripEdges(pieces[0]);
          current.raw = rest;
          if (pieces.length === 2) {
            current.fix = pieces[1].trim();
            field = "fix";
          }
        }
        continue;
      }
      if (!current) {
        current = { step: null, wrong: "", fix: "", raw: "" };
        field = "wrong";
      }
      const wrongMatch = WRONG_LINE.exec(line);
      if (wrongMatch) {
        field = "wrong";
        const extra = wrongMatch[1].trim();
        if (extra) {
          current.wrong = `${current.wrong} ${extra}`.trim();
          current.raw = `${current.raw} ${extra}`.trim();
        }
        continue;
      }
      const fixMatch = FIX_LINE.exec(line);
      if (fixMatch) {
        field = "fix";
        const extra = fixMatch[1].trim();
        if (extra) {
          current.fix = `${current.fix} ${extra}`.trim();
          current.raw = `${current.raw} ${extra}`.trim();
        }
        continue;
      }
      if (line.trim()) {
        current[field] = `${current[field]} ${line.trim()}`.trim();
        current.raw = `${current.raw} ${line.trim()}`.trim();
      }
    }
    flush();
    const kept = items.filter((item) => `${item.wrong}${item.fix}${item.raw}`.trim() || item.step !== null);
    if (!kept.length) return { clean_claim: true, items: [] };
    return { clean_claim: false, items: kept };
  }

  function itemText(item) {
    return [item.wrong, item.fix, item.raw].filter(Boolean).join(" ");
  }

  function chooseError(item, errors) {
    const text = itemText(item);
    const scored = errors.map((error, index) => {
      const [score, cues] = signal(text, error);
      const distance = item.step === null ? null : Math.abs(item.step - error.step);
      return [index, distance, isStrong(score, cues), score, cues];
    });
    if (item.step !== null) {
      const exact = scored.filter((row) => row[1] === 0);
      if (exact.length) return exact[0][0];
      const near = scored.filter((row) => row[1] !== null && row[1] <= 1);
      if (near.length === 1) return near[0][0];
      if (near.length > 1) {
        near.sort((a, b) => (b[2] - a[2]) || (b[3] - a[3]) || (b[4] - a[4]));
        return near[0][0];
      }
    }
    const strong = scored.filter((row) => row[2]);
    if (!strong.length) return null;
    strong.sort((a, b) => (b[3] - a[3]) || (b[4] - a[4]));
    return strong[0][0];
  }

  function rowComment(found, diagnosis, fix, lang) {
    if (lang === "zh") {
      if (!found) return "这一步没有被指出为错误的根源。";
      if (diagnosis === 1 && fix === 1) return "你指出了被用错的规则，并给出了能还原正确步骤的改正。";
      if (diagnosis >= 0.5 && fix === 0) return "方向是对的，但改正还没有写出正确的那一步。";
      if (diagnosis === 0 && fix >= 0.5) return "改正的方向对，但还需要点明失效的是哪一条规则。";
      if (diagnosis === 0) return "你标出了这一步，但还没有说明哪条规则或事实出了问题。";
      return "方向对。把诊断或改正写得更紧一些。";
    }
    if (!found) return "This step was not identified as the root error.";
    if (diagnosis === 1 && fix === 1) {
      return "You named the broken rule and gave a correction that restores the valid step.";
    }
    if (diagnosis >= 0.5 && fix === 0) {
      return "You are in the right area, but the fix does not yet state the corrected step.";
    }
    if (diagnosis === 0 && fix >= 0.5) {
      return "The correction is pointed the right way, but name the rule that failed.";
    }
    if (diagnosis === 0) return "You marked the step, but the note does not yet say which rule or fact fails.";
    return "Right area. Tighten the diagnosis or the corrected step.";
  }

  function makeFeedback(errors, rows, falseAlarms, revealed, lang) {
    if (lang === "zh") {
      if (revealed) {
        return "答案已经揭晓，因此每一处埋入的错误都算作未找到。下一轮之前先读完改正。";
      }
      const missed = errors.filter((error, index) => !rows[index].found);
      const sentences = [];
      if (!errors.length) {
        if (!falseAlarms.length) {
          sentences.push("这份解答是正确的，你也把它当成正确的。相信没有错误的推导，同样是这项能力的一部分。");
        } else {
          sentences.push("这份解答是正确的。把正确的步骤标成错误会扣分，所以先核对再否定。");
        }
      } else {
        if (!missed.length && !falseAlarms.length) {
          sentences.push("你找出了每一处埋入的错误，也没有把正确的步骤标错。");
        }
        if (missed.length) sentences.push(`你漏掉了 ${missed.length} 处埋入的错误。${missed[0].catch_rule}`);
        if (falseAlarms.length) {
          sentences.push("最后一行错了，并不表示前面每一行都错。先找到第一处断裂。");
        }
      }
      sentences.push("改正某一步之后，把由它推出的后续步骤重做一遍。");
      return sentences.join(" ");
    }
    if (revealed) {
      return "The key is revealed, so every planted error counts as missed. Read the correction before the next round.";
    }
    const missed = errors.filter((error, index) => !rows[index].found);
    const sentences = [];
    if (!errors.length) {
      if (!falseAlarms.length) {
        sentences.push("This solution was clean, and you treated it as clean. Trusting correct work is part of the skill.");
      } else {
        sentences.push("This solution was clean. Flagging a correct step costs a point, so verify a claim before you reject it.");
      }
    } else {
      if (!missed.length && !falseAlarms.length) {
        sentences.push("You caught every planted error, and you did not flag a correct step.");
      }
      if (missed.length) sentences.push(`You missed ${missed.length} planted error(s). ${missed[0].catch_rule}`);
      if (falseAlarms.length) {
        sentences.push("A wrong final line does not make every earlier line wrong. Find the first line that breaks.");
      }
    }
    sentences.push("After you correct a step, redo the lines that follow from it.");
    return sentences.join(" ");
  }

  function whyCorrect(step, level, lang) {
    if (lang === "zh") {
      if (level === 0) return `这一轮是无错解答，所以步骤 ${step} 是对的。把它标成错误属于误报。`;
      return `步骤 ${step} 是对的。它出现在每一处埋入的错误之前，所以后面的错误结果不能说明这一行是假的。`;
    }
    if (level === 0) return `This round is clean, so step ${step} is valid. Flagging it is a false alarm.`;
    return `Step ${step} is valid. It is earlier than every planted mistake, so a wrong result later does not make this line false.`;
  }

  function sheetLang(entry) {
    return entry && entry.lang === "zh" ? "zh" : "en";
  }

  function claimText(item) {
    const text = (item.wrong || item.raw || item.fix || "").trim().replace(/\s+/g, " ");
    return text.slice(0, 140);
  }

  function blankGrade(nErrors, lang) {
    return {
      errors: Array.from({ length: nErrors }, () => ({ found: false, diagnosis: 0, fix: 0, comment: "" })),
      false_alarms: [],
      bounties: [],
      feedback: makeFeedback([], [], [], true, lang || "en"),
    };
  }

  function gradeFindings(entry, findings) {
    lex();
    const lang = sheetLang(entry);
    const errors = entry.key.errors;
    const parsed = parseFindings(findings);
    const items = parsed.clean_claim ? [] : parsed.items;
    const buckets = errors.map(() => []);
    const used = new Set();
    items.forEach((item, index) => {
      const chosen = chooseError(item, errors);
      if (chosen === null) return;
      buckets[chosen].push(item);
      used.add(index);
    });
    const rows = errors.map((error, index) => {
      const group = buckets[index];
      if (!group.length) {
        return { found: false, diagnosis: 0, fix: 0, comment: rowComment(false, 0, 0, lang) };
      }
      const wrongText = group.map((item) => item.wrong || item.raw || "").join(" ").trim();
      const fixText = group.map((item) => item.fix || "").join(" ").trim() || wrongText;
      const diagnosis = diagnosisScore(wrongText, error);
      const fix = fixScore(fixText, error);
      return { found: true, diagnosis, fix, comment: rowComment(true, diagnosis, fix, lang) };
    });
    const falseAlarms = [];
    const level = entry.key.level;
    items.forEach((item, index) => {
      if (used.has(index) || item.step === null) return;
      if (errors.some((error) => error.step < item.step)) return;
      falseAlarms.push({
        step: item.step,
        claim: claimText(item),
        why_correct: whyCorrect(item.step, level, lang),
      });
    });
    return {
      errors: rows,
      false_alarms: falseAlarms,
      bounties: [],
      feedback: makeFeedback(errors, rows, falseAlarms, false, lang),
    };
  }

  function lightRowComment(found, diagnosis, fix, lang) {
    if (lang === "zh") {
      if (!found) return "这一处没有被标红。";
      if (diagnosis === 1 && fix === 1) return "定位、错因和改法全部命中！";
      if (diagnosis === 1 && fix === 0) return "定位和错因都对，改法可以再核对一下。";
      if (diagnosis === 0 && fix === 1) return "定位和改法对了，错因选偏了一点。";
      return "标红位置对了，错因和改法还可以再对照复盘。";
    }
    if (!found) return "This flaw was not flagged.";
    if (diagnosis === 1 && fix === 1) return "Spot-on: right location, diagnosis, and fix.";
    if (diagnosis === 1 && fix === 0) return "Right location and diagnosis; check the fix.";
    if (diagnosis === 0 && fix === 1) return "Right location and fix; check the diagnosis.";
    return "You flagged the right spot — review the diagnosis and fix below.";
  }

  function lightWhyCorrect(step, level, errors, lang) {
    const earlier = errors.filter((error) => error.step < step).map((error) => error.step);
    if (lang === "zh") {
      if (level === 0) return `本题其实完全正确，第 ${step} 处并没有错误。`;
      if (earlier.length) return `第 ${step} 处不是错误的源头，真正的漏洞出在更前面的第 ${earlier[0]} 处。`;
      return `第 ${step} 处本身没有问题，可以放心通过。`;
    }
    if (level === 0) return `This item is completely clean, so item ${step} has no flaw.`;
    if (earlier.length) return `Item ${step} is not the root flaw — the real break happened earlier at item ${earlier[0]}.`;
    return `Item ${step} is valid as written.`;
  }

  function lightFeedback(errors, rows, falseAlarms, lang) {
    const missed = errors.filter((error, index) => !rows[index].found);
    if (lang === "zh") {
      if (!errors.length) {
        if (!falseAlarms.length) return "判断精准：这道题确实没毛病，你没有被带偏。";
        return "这道题本身没有错误。高准确度的秘诀是只标红真正站不住脚的那一行。";
      }
      const parts = [];
      if (!missed.length && !falseAlarms.length) {
        parts.push("全中且零误报！抓错非常利落。");
      } else if (!missed.length) {
        parts.push("所有隐藏错误都被你抓出来了，顺手少标几处正确步骤就更稳。");
      } else {
        parts.push(`漏掉了 ${missed.length} 处错误。${missed[0].catch_rule}`);
      }
      if (falseAlarms.length && missed.length) {
        parts.push("不确定时先只标最可疑的第一处断裂，保持高准确度。");
      }
      return parts.join(" ");
    }
    if (!errors.length) {
      if (!falseAlarms.length) return "Sharp judgment: this one had no flaws, and you trusted valid reasoning.";
      return "This item was actually clean. High accuracy comes from flagging only lines that genuinely break.";
    }
    const parts = [];
    if (!missed.length && !falseAlarms.length) {
      parts.push("Clean sweep with 100% precision — every flaw caught and zero false alarms.");
    } else if (!missed.length) {
      parts.push("You caught every flaw! Trim the extra flags on valid lines for even higher precision.");
    } else {
      parts.push(`Missed ${missed.length} flaw(s). ${missed[0].catch_rule}`);
    }
    if (falseAlarms.length && missed.length) {
      parts.push("When unsure, flag only the first clear break to keep your accuracy high.");
    }
    return parts.join(" ");
  }

  function gradeSelections(entry, selections, cleanClaim) {
    const lang = sheetLang(entry);
    const errors = entry.key.errors;
    const level = entry.key.level;
    const nSteps = entry.steps.length;

    const byStep = new Map();
    if (!cleanClaim && Array.isArray(selections)) {
      for (const item of selections) {
        if (!item || typeof item !== "object") continue;
        const step = item.step;
        if (typeof step === "boolean" || !Number.isInteger(step) || step < 1 || step > nSteps) continue;
        byStep.set(step, {
          step,
          diagnosis_id: String(item.diagnosis_id || "").trim(),
          fix_id: String(item.fix_id || "").trim(),
          diagnosis_label: String(item.diagnosis_label || "").trim(),
        });
      }
    }

    const flawSteps = new Set();
    const rows = errors.map((error) => {
      flawSteps.add(error.step);
      const picked = byStep.get(error.step);
      if (!picked) {
        return { found: false, diagnosis: 0, fix: 0, comment: lightRowComment(false, 0, 0, lang) };
      }
      const diag = picked.diagnosis_id && picked.diagnosis_id === error.diagnosis_answer ? 1 : 0;
      const fix = picked.fix_id && picked.fix_id === error.fix_answer ? 1 : 0;
      return { found: true, diagnosis: diag, fix, comment: lightRowComment(true, diag, fix, lang) };
    });

    const falseAlarms = [];
    const sortedSteps = [...byStep.keys()].sort((a, b) => a - b);
    for (const step of sortedSteps) {
      if (flawSteps.has(step)) continue;
      const picked = byStep.get(step);
      const claim = (picked.diagnosis_label || picked.diagnosis_id || "").slice(0, 140);
      falseAlarms.push({
        step,
        claim,
        why_correct: lightWhyCorrect(step, level, errors, lang),
      });
    }

    return {
      errors: rows,
      false_alarms: falseAlarms,
      bounties: [],
      feedback: lightFeedback(errors, rows, falseAlarms, lang),
    };
  }

  function pyRound(value) {
    const sign = value < 0 ? -1 : 1;
    const magnitude = Math.abs(value);
    const floor = Math.floor(magnitude);
    const frac = magnitude - floor;
    let whole;
    if (frac > 0.5) whole = floor + 1;
    else if (frac < 0.5) whole = floor;
    else whole = floor % 2 === 0 ? floor : floor + 1;
    return sign * whole;
  }

  function scoreRound(nErrors, grade, hintsUsed) {
    const rows = grade.errors || [];
    let earned = 0;
    for (const row of rows) if (row.found) earned += 1 + row.diagnosis + row.fix;
    let possible = 3 * nErrors;
    if (nErrors === 0) {
      earned = 3;
      possible = 3;
    }
    earned += 3 * (grade.bounties || []).length;
    const penalty = (grade.false_alarms || []).length + 0.5 * hintsUsed;
    const ratio = Math.max(0, Math.min(1, (earned - penalty) / possible));
    return {
      score: pyRound(100 * ratio),
      found: rows.filter((row) => row.found).length,
      planted: nErrors,
      false_alarms: (grade.false_alarms || []).length,
      bounties: (grade.bounties || []).length,
      hints_used: hintsUsed,
    };
  }

  function nextMode(mode, level, score) {
    if (score >= 80) return mode === "blind" || level <= 1 ? "blind" : String(level - 1);
    if (score < 40) {
      if (mode === "blind") return "2";
      if (level > 0) return String(Math.min(4, level + 1));
    }
    return mode;
  }

  function nextCommand(topic, title, mode, level, score) {
    const shown = score == null ? mode : nextMode(mode, level, score);
    const label = (topic.length <= 60 ? topic : title).trim().split(/\s+/).join(" ").replaceAll('"', "'");
    return `python redpen.py new "${label}" --level ${shown}`;
  }

  function canonicalize(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(",")}}`;
  }

  function commitmentOk(key, expected) {
    if (typeof require !== "function") return null;
    const hex = require("crypto").createHash("sha256").update(canonicalize(key), "utf8").digest("hex");
    return hex === expected;
  }

  function levelName(level, lang) {
    if (lang === "zh") return ZH_LEVELS[level];
    return LEVELS[level];
  }

  function hintLadder(mode, level, steps, errors, lang) {
    const hints = [];
    if (lang === "zh") {
      if (mode === "blind" || level >= 2) {
        hints.push(`这份解答里有 ${errors.length} 处故意埋入的错误。`);
      }
      errors.forEach((error, index) => {
        const low = Math.max(1, error.step - 1);
        const high = Math.min(steps.length, error.step + 1);
        hints.push(`第 ${index + 1} 处错误：仔细看步骤 ${low}-${high}。`);
        hints.push(`第 ${index + 1} 处错误：${error.hint}`);
      });
      return hints;
    }
    if (mode === "blind" || level >= 2) {
      hints.push(`This worksheet contains ${errors.length} planted error(s).`);
    }
    errors.forEach((error, index) => {
      const low = Math.max(1, error.step - 1);
      const high = Math.min(steps.length, error.step + 1);
      hints.push(`Error ${index + 1}: look closely at steps ${low}-${high}.`);
      hints.push(`Error ${index + 1}: ${error.hint}`);
    });
    return hints;
  }

  function buildDebrief(entry, mode, hintsUsed, grade, revealed, grader, verdictOnly = false) {
    const key = entry.key;
    const lang = sheetLang(entry);
    const scored = verdictOnly ? {
      score: null,
      found: grade.errors.filter((row) => row.found).length,
      planted: key.errors.length,
      false_alarms: grade.false_alarms.length,
      bounties: grade.bounties.length,
      hints_used: hintsUsed,
    } : scoreRound(key.errors.length, grade, hintsUsed);
    const score = revealed ? null : scored.score;
    const errors = key.errors.map((error, index) => {
      const row = grade.errors[index];
      return {
        index: index + 1,
        step: error.step,
        category: error.category,
        found: row.found,
        diagnosis: row.diagnosis,
        fix: row.fix,
        shown: error.corrupted,
        correct: error.original,
        why_wrong: error.why_wrong,
        why_tempting: error.why_tempting,
        catch_rule: error.catch_rule,
        comment: row.comment || "",
        practice_problem: error.practice.problem,
        practice_answer: error.practice.answer,
      };
    });
    return {
      title: entry.title,
      grader: grader || "auto",
      score,
      revealed: !!revealed,
      found: scored.found,
      planted: scored.planted,
      false_alarms: scored.false_alarms,
      bounties: scored.bounties,
      hints_used: scored.hints_used,
      level: entry.level,
      level_name: levelName(entry.level, lang),
      mode,
      commitment: entry.commitment,
      commitment_short: entry.commitment.slice(0, 12),
      commitment_ok: commitmentOk(key, entry.commitment),
      verified: entry.verified,
      feedback: grade.feedback || "",
      next: verdictOnly ? "" : nextCommand(entry.topic, entry.title, mode, entry.level, score),
      clean_steps: key.clean_steps.slice(),
      clean_final_answer: key.clean_final_answer,
      explanation: key.explanation || "",
      stakes: key.stakes || "",
      errors,
      false_alarm_details: (grade.false_alarms || []).slice(),
      bounty_details: (grade.bounties || []).slice(),
      reference_check: key.reference_check || "none",
    };
  }

  return {
    init,
    parseFindings,
    gradeFindings,
    gradeSelections,
    blankGrade,
    scoreRound,
    hintLadder,
    canonicalize,
    buildDebrief,
    LEVELS,
  };
});
