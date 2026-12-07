/**
 * AITU GRADES — Local Client-Side Syllabus Parser (PDF, DOCX, TXT, Paste)
 * Zero API keys required. Extracts gradable assignments, weights (%), max scores,
 * categories (RK1 / RK2 / Final), and automatically splits grouped items (e.g. "5 labs — 20%").
 */

window.AituSyllabusParser = (function () {
  const PDF_WORKER_URL = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";

  const SYLLABUS_PRESETS = {
    it_practice: {
      label: "IT / Программирование (Лабы + Проект + Final)",
      items: [
        { name: "Assignment 1", category: "rk1", weight: 5, maxScore: 100 },
        { name: "Assignment 2", category: "rk1", weight: 5, maxScore: 100 },
        { name: "Assignment 3", category: "rk1", weight: 5, maxScore: 100 },
        { name: "Midterm Exam / Defense", category: "rk1", weight: 15, maxScore: 100 },
        { name: "Assignment 4", category: "rk2", weight: 5, maxScore: 100 },
        { name: "Assignment 5", category: "rk2", weight: 5, maxScore: 100 },
        { name: "Endterm Project", category: "rk2", weight: 20, maxScore: 100 },
        { name: "Final Exam", category: "final", weight: 40, maxScore: 100 }
      ]
    },
    math_theory: {
      label: "Математика / Теория (Квизы + ДЗ + РК + Final)",
      items: [
        { name: "Quiz 1", category: "rk1", weight: 5, maxScore: 100 },
        { name: "Homework (Weeks 1–5)", category: "rk1", weight: 5, maxScore: 100 },
        { name: "Midterm Exam", category: "rk1", weight: 20, maxScore: 100 },
        { name: "Quiz 2", category: "rk2", weight: 5, maxScore: 100 },
        { name: "Homework (Weeks 6–10)", category: "rk2", weight: 5, maxScore: 100 },
        { name: "Endterm Exam", category: "rk2", weight: 20, maxScore: 100 },
        { name: "Final Exam", category: "final", weight: 40, maxScore: 100 }
      ]
    },
    language_soft: {
      label: "Языковой / Гуманитарный (Эссе + Презентация + Final)",
      items: [
        { name: "Class Participation", category: "rk1", weight: 10, maxScore: 100 },
        { name: "Essay / Written Task", category: "rk1", weight: 10, maxScore: 100 },
        { name: "Midterm Test / Speaking", category: "rk1", weight: 10, maxScore: 100 },
        { name: "Group Presentation", category: "rk2", weight: 15, maxScore: 100 },
        { name: "Endterm Assessment", category: "rk2", weight: 15, maxScore: 100 },
        { name: "Final Exam", category: "final", weight: 40, maxScore: 100 }
      ]
    }
  };

  async function extractTextFromPdf(file) {
    if (typeof pdfjsLib === "undefined") {
      throw new Error("Библиотека pdf.js не загрузилась. Проверьте подключение к интернету или вставьте текст вручную.");
    }
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;

    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    const allLines = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();

      // Group PDF text runs by Y coordinate so table rows remain on a single line
      const rows = [];
      for (const item of textContent.items) {
        const str = (item.str || "").trim();
        if (!str) continue;
        const x = item.transform ? item.transform[4] : 0;
        const y = item.transform ? item.transform[5] : 0;

        let row = rows.find((r) => Math.abs(r.y - y) < 4.5);
        if (!row) {
          row = { y, cells: [] };
          rows.push(row);
        }
        row.cells.push({ x, str });
      }

      rows.sort((a, b) => b.y - a.y);
      for (const r of rows) {
        r.cells.sort((a, b) => a.x - b.x);
        allLines.push(r.cells.map((c) => c.str).join("   "));
      }
    }

    return allLines.join("\n");
  }

  async function extractTextFromDocx(file) {
    if (typeof mammoth === "undefined") {
      throw new Error("Библиотека mammoth.js не загрузилась. Вставьте текст силлабуса вручную.");
    }
    const arrayBuffer = await file.arrayBuffer();
    try {
      const res = await mammoth.convertToHtml({ arrayBuffer });
      const doc = new DOMParser().parseFromString(res.value, "text/html");
      const lines = [];
      doc.querySelectorAll("tr, p, li, h1, h2, h3, h4").forEach((el) => {
        if (el.tagName === "TR") {
          const cells = Array.from(el.querySelectorAll("td, th"))
            .map((c) => c.textContent.replace(/\s+/g, " ").trim())
            .filter(Boolean);
          if (cells.length) lines.push(cells.join("   "));
        } else if (!el.closest("td, th")) {
          const t = el.textContent.replace(/\s+/g, " ").trim();
          if (t) lines.push(t);
        }
      });
      return lines.join("\n");
    } catch (_) {
      const raw = await mammoth.extractRawText({ arrayBuffer });
      return raw.value || "";
    }
  }

  async function extractTextFromFile(file) {
    if (!file) throw new Error("Файл не выбран.");
    const name = (file.name || "").toLowerCase();
    if (name.endsWith(".pdf")) return await extractTextFromPdf(file);
    if (name.endsWith(".docx")) return await extractTextFromDocx(file);
    if (name.endsWith(".txt") || name.endsWith(".csv") || name.endsWith(".md")) {
      return await file.text();
    }
    throw new Error("Поддерживаются файлы PDF (.pdf), Word (.docx) и текст (.txt).");
  }

  function inferCategory(name, currentSection) {
    const t = name.toLowerCase();
    if (/\b(final|экзамен|итоговый\s*контроль|қорытынды)\b/.test(t)) return "final";
    if (/\b(endterm|рк\s*2|rk\s*2|2nd\s*attestation|attestation\s*2|рубежный\s*контроль\s*2)\b/.test(t)) return "rk2";
    if (/\b(midterm|рк\s*1|rk\s*1|1st\s*attestation|attestation\s*1|рубежный\s*контроль\s*1)\b/.test(t)) return "rk1";
    return currentSection || "general";
  }

  function isNoiseLine(line) {
    const l = line.toLowerCase();
    if (l.length < 3) return true;
    // Skip grading scale rows ("95-100%", "90–94%", "A- 3.67")
    if (/\b(95|90|85|80|75|70|65|60|55|50)\s*[-–—]\s*(100|94|89|84|79|74|69|64|59|54)\b/.test(l)) return true;
    if (/\b0\s*[-–—]\s*49\b/.test(l)) return true;
    if (/\b(gpa|ects|letter grade|traditional|буквенн|кредит|plagiarism|плагиат|retake|пересдач|fx\s*exam|\bfx\b|attendance|посещаем|absence|пропуск|threshold|порог|minimum|не менее|must be at least|less than)\b/.test(l)) {
      return true;
    }
    // Skip grand total rows ("Total 100%", "Итого 100%")
    if (/^(total|grand total|course total|overall|итого|всего|барлығы|total\s*score)[\s:\-–—]*100\b/.test(l)) return true;
    if (/\b(total|итого|всего)\b/.test(l) && /\b100\s*%/.test(l)) return true;
    return false;
  }

  function extractMaxScore(line) {
    const m1 = line.match(/(?:max|макс|out\s*of|из)\s*[:=]?\s*(\d+(?:\.\d+)?)/i);
    if (m1) {
      const v = parseFloat(m1[1]);
      if (v > 0 && v <= 1000) return v;
    }
    const m2 = line.match(/\/\s*(\d+(?:\.\d+)?)\s*(?:pts|points|б|бал|score)?\b/i);
    if (m2) {
      const v = parseFloat(m2[1]);
      if (v > 0 && v <= 1000) return v;
    }
    return 100;
  }

  function singularizeLabel(base) {
    const clean = base.replace(/[:\-–—•*]+$/g, "").trim();
    const map = [
      [/assignments$/i, "Assignment"],
      [/homeworks?$/i, "Homework"],
      [/labs?$/i, "Lab"],
      [/lab\s*works?$/i, "Lab"],
      [/quizzes$/i, "Quiz"],
      [/tests$/i, "Test"],
      [/projects$/i, "Project"],
      [/tasks$/i, "Task"],
      [/essays$/i, "Essay"],
      [/presentations$/i, "Presentation"],
      [/лабораторных(\s*работ)?$/i, "Лабораторная"],
      [/лабораторные(\s*работы)?$/i, "Лабораторная"],
      [/домашних(\s*заданий|\s*работ)?$/i, "Домашка"],
      [/домашние(\s*задания|\s*работы)?$/i, "Домашка"],
      [/практических(\s*работ)?$/i, "Практика"],
      [/квизов|квиза|квизы$/i, "Квиз"],
      [/тестов|теста|тесты$/i, "Тест"],
      [/заданий|задания$/i, "Задание"]
    ];
    for (const [rx, rep] of map) {
      if (rx.test(clean)) return clean.replace(rx, rep);
    }
    return clean;
  }

  /**
   * Detects patterns like:
   * - "5 assignments (4% each)" or "5 labs x 5%" -> 5 items of 4% / 5% each
   * - "4 assignments — 20%" or "Assignments (1-5) 25%" -> splits total weight evenly
   */
  function expandGroupedItem(name, weight, category, maxScore, fullLine) {
    // Pattern 1: "5 labs x 4%" or "5 assignments (4% each)"
    const eachMatch = fullLine.match(/\b(\d{1,2})\s+([a-zA-Zа-яА-ЯёЁ\s]{2,28}?)\s*(?:[x×*]|по|\()\s*(\d+(?:[.,]\d+)?)\s*%/i);
    if (eachMatch) {
      const count = parseInt(eachMatch[1], 10);
      const unitWeight = parseFloat(eachMatch[3].replace(",", "."));
      if (count >= 2 && count <= 15 && unitWeight > 0 && count * unitWeight <= 100) {
        const label = singularizeLabel(eachMatch[2]);
        return Array.from({ length: count }, (_, i) => ({
          name: `${label} ${i + 1}`,
          category,
          weight: Math.round(unitWeight * 10) / 10,
          maxScore
        }));
      }
    }

    // Pattern 2: "Assignments (1-5)" or "Labs 1–4"
    const rangeMatch = name.match(/([a-zA-Zа-яА-ЯёЁ\s]{2,28}?)\s*\(?(\d{1,2})\s*[-–—]\s*(\d{1,2})\)?/);
    if (rangeMatch) {
      const start = parseInt(rangeMatch[2], 10);
      const end = parseInt(rangeMatch[3], 10);
      const count = end - start + 1;
      if (count >= 2 && count <= 15 && !/week|недел/i.test(rangeMatch[1])) {
        const label = singularizeLabel(rangeMatch[1]);
        const perWeight = Math.round((weight / count) * 10) / 10;
        return Array.from({ length: count }, (_, i) => ({
          name: `${label} ${start + i}`,
          category,
          weight: perWeight,
          maxScore
        }));
      }
    }

    // Pattern 3: Leading count "5 Assignments" or "4 лабораторных работ" or "Quizzes (3)"
    const countMatch =
      name.match(/^(\d{1,2})\s+([a-zA-Zа-яА-ЯёЁ\s]{3,30})$/) ||
      name.match(/^([a-zA-Zа-яА-ЯёЁ\s]{3,30}?)\s*\((\d{1,2})\)$/);
    if (countMatch) {
      const isLeading = /^\d/.test(countMatch[1]);
      const count = parseInt(isLeading ? countMatch[1] : countMatch[2], 10);
      const rawLabel = isLeading ? countMatch[2] : countMatch[1];
      if (
        count >= 2 &&
        count <= 15 &&
        !/week|недел|рк|rk|attestation|semester|trimester/i.test(rawLabel)
      ) {
        const label = singularizeLabel(rawLabel);
        const perWeight = Math.round((weight / count) * 10) / 10;
        return Array.from({ length: count }, (_, i) => ({
          name: `${label} ${i + 1}`,
          category,
          weight: perWeight,
          maxScore
        }));
      }
    }

    return [{ name, category, weight, maxScore }];
  }

  function parseSyllabusText(rawText) {
    const lines = String(rawText || "")
      .replace(/\r/g, "\n")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean);

    // If full syllabus document (> 25 lines), focus on the assessment/grading section first
    let targetLines = lines;
    if (lines.length > 25) {
      const startIdx = lines.findIndex((l) =>
        /\b(assessment|grading\s*(policy|system|criteria|breakdown|scheme|distribution)?|evaluation|course\s*evaluation|оценивани|критерии\s*оцен|распределение\s*баллов|бағалау)\b/i.test(
          l
        )
      );
      if (startIdx !== -1) {
        targetLines = lines.slice(startIdx, Math.min(lines.length, startIdx + 90));
      }
    }

    let currentSection = "general";
    let candidates = [];

    const scanLines = (lineList, allowPlainPoints) => {
      const found = [];
      currentSection = "general";

      for (const line of lineList) {
        const lower = line.toLowerCase();

        // Update section tracker if heading mentions RK1 / RK2 / Final
        if (/^(register\s*)?(midterm|рк\s*1|rk\s*1|first\s*attestation|1st\s*attestation)/i.test(lower) && !/\d+\s*%/.test(lower)) {
          currentSection = "rk1";
          continue;
        }
        if (/^(register\s*)?(endterm|рк\s*2|rk\s*2|second\s*attestation|2nd\s*attestation)/i.test(lower) && !/\d+\s*%/.test(lower)) {
          currentSection = "rk2";
          continue;
        }
        if (/^(register\s*)?(final\s*exam|final\s*assessment|итоговый\s*экзамен)/i.test(lower) && !/\d+\s*%/.test(lower)) {
          currentSection = "final";
          continue;
        }

        if (isNoiseLine(line)) continue;

        // Match percentage anywhere in line ("Assignment 1 — 10%", "15% Project")
        let weight = null;
        let namePart = "";

        const pctMatch = line.match(/(\d+(?:[.,]\d+)?)\s*%/);
        if (pctMatch) {
          weight = parseFloat(pctMatch[1].replace(",", "."));
          namePart = line
            .replace(pctMatch[0], " ")
            .replace(/(?:max|макс|out\s*of)\s*[:=]?\s*\d+(?:\.\d+)?/gi, " ")
            .replace(/\/\s*\d+(?:\.\d+)?\s*(?:pts|points|б|бал)?/gi, " ");
        } else if (allowPlainPoints) {
          const ptsMatch = line.match(/(\d+(?:[.,]\d+)?)\s*(?:pts|points|point|баллов|балла|б\.?)\b/i);
          if (ptsMatch) {
            weight = parseFloat(ptsMatch[1].replace(",", "."));
            namePart = line.replace(ptsMatch[0], " ");
          }
        }

        if (weight === null || weight <= 0 || weight >= 100) continue;

        // Clean item name
        namePart = namePart
          .replace(/^[\d\.\)\-–—•*]+\s*/, "")
          .replace(/\(\s*\)/g, "")
          .replace(/\s+/g, " ")
          .trim()
          .replace(/[\s\-–—:|•]+$/g, "")
          .trim();

        if (!namePart || namePart.length < 2 || namePart.length > 75) continue;
        // Skip generic non-assessment lines like "Minimum attendance 70%"
        if (/^(minimum|passing|required|policy|scale|grade|attendance\s*requirement)/i.test(namePart)) continue;

        const category = inferCategory(namePart, currentSection);
        const maxScore = extractMaxScore(line);
        const expanded = expandGroupedItem(namePart, weight, category, maxScore, line);
        found.push(...expanded);
      }
      return found;
    };

    candidates = scanLines(targetLines, false);
    if (candidates.length < 2) {
      // Retry with plain points enabled and full document if section scan was too narrow
      candidates = scanLines(targetLines, true);
    }
    if (candidates.length < 2 && targetLines !== lines) {
      candidates = scanLines(lines, false);
      if (candidates.length < 2) candidates = scanLines(lines, true);
    }

    // Deduplicate exact duplicate names
    const unique = [];
    const seen = new Set();
    for (const item of candidates) {
      const key = `${item.name.toLowerCase()}_${item.weight}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(item);
      }
    }

    // Smart cleanup: if summary category rows (like "Register Midterm 30%" or "РК1 30%")
    // coexist with individual assignments whose sum is ~100%, drop the redundant parent rows
    const sumAll = unique.reduce((s, x) => s + x.weight, 0);
    let cleaned = unique;
    if (sumAll > 115) {
      const withoutCategoryTotals = unique.filter(
        (x) => !/^(register\s*)?(midterm|endterm|рк\s*1|рк\s*2|rk\s*1|rk\s*2|current\s*control|continuous\s*assessment|текущий\s*контроль|рейтинг\s*допуска)$/i.test(x.name.trim())
      );
      const subSum = withoutCategoryTotals.reduce((s, x) => s + x.weight, 0);
      if (withoutCategoryTotals.length >= 2 && Math.abs(subSum - 100) < Math.abs(sumAll - 100)) {
        cleaned = withoutCategoryTotals;
      }
    }

    const totalWeight = Math.round(cleaned.reduce((s, x) => s + x.weight, 0) * 10) / 10;

    return {
      items: cleaned.map((item, idx) => ({
        id: `syl_${Date.now()}_${idx}`,
        name: item.name,
        category: item.category,
        weight: Math.round(item.weight * 10) / 10,
        maxScore: item.maxScore || 100,
        score: 0,
        locked: false,
        source: "syllabus"
      })),
      totalWeight
    };
  }

  function getPresetItems(presetKey) {
    const preset = SYLLABUS_PRESETS[presetKey];
    if (!preset) return [];
    return preset.items.map((item, idx) => ({
      id: `pre_${Date.now()}_${idx}`,
      name: item.name,
      category: item.category,
      weight: item.weight,
      maxScore: item.maxScore || 100,
      score: 0,
      locked: false,
      source: "syllabus"
    }));
  }

  return {
    SYLLABUS_PRESETS,
    extractTextFromFile,
    parseSyllabusText,
    getPresetItems
  };
})();
