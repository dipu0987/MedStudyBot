const {
  Client,
  GatewayIntentBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType
} = require("discord.js");
const { createClient } = require("@supabase/supabase-js");
const cron = require("node-cron");
const PDFDocument = require("pdfkit");
const pdf = require("pdf-parse");
const fs = require("fs");

// add this:
const fetch = (...args) =>
  import("node-fetch").then(({ default: fetch }) => fetch(...args));

// store last notes list per user for edit/delete
const lastNotesCache = {};
// store last shown books list per user (for !getbook)
const lastBooksCache = {};
// MCQ duel state: per channel
const activeDuels = {};
const lastFilesCache = {}; // for !myfiles / !getfile / !deletefile
const lastDrugSearch = {}; // per-user search results for button selection
// ---------- ENV ----------
process.on("unhandledRejection", (reason, promise) => {
  console.error("UNHANDLED REJECTION:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT EXCEPTION:", err);
});
console.log("Env check:", {
  DISCORD_TOKEN: !!process.env.DISCORD_TOKEN,
  OPENAI_API_KEY: !!process.env.OPENAI_API_KEY,
  SUPABASE_URL: !!process.env.SUPABASE_URL,
  SUPABASE_ANON_KEY: !!process.env.SUPABASE_ANON_KEY,
});

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

// Channel IDs (set in secrets)
const MAIN_CHANNEL_ID = process.env.MAIN_CHANNEL_ID;      // for theory + exams
const QUESTION_CHANNEL_ID = process.env.QUESTION_CHANNEL_ID || MAIN_CHANNEL_ID; // for 8-hourly questions

if (!DISCORD_TOKEN || !OPENAI_API_KEY || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.log("❌ Missing env vars: DISCORD_TOKEN, OPENAI_API_KEY, SUPABASE_URL, SUPABASE_ANON_KEY");
}

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

// last MCQ per channel (for answer checking)
const lastQuestionByChannel = {};
// decide whose notes to show: self or mentioned user
function resolveNotesTarget(msg, argsArray) {
  let targetUser = msg.author;
  let remainingArgs = argsArray;

  const mentioned = msg.mentions.users.first();
  if (mentioned) {
    targetUser = mentioned;
    // remove mention token from args
    remainingArgs = argsArray.filter(a => !a.startsWith("<@"));
  }
  return { targetUser, remainingArgs };
}

// ---------- HELPERS ----------
function todayDate() {
  return new Date().toISOString().slice(0, 10);
}
// Format date in Asia/Kolkata as dd/mm/yy, hh:mm
function formatDateIST(isoString) {
  if (!isoString) return "";
  const d = new Date(isoString);
  return d.toLocaleString("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }); // example: 29/11/25, 08:30
}
async function generateWelcomePDF(username) {
  return new Promise((resolve, reject) => {
    const safeName = (username || "user").replace(/[^a-z0-9]/gi, "_");
    const fileName = `Welcome_${safeName}.pdf`;

    const doc = new PDFDocument({ margin: 40 });
    const stream = fs.createWriteStream(fileName);
    doc.pipe(stream);

    // Colors
    const primaryBlue = "#0a84ff";
    const accentRed = "#ff3b30";
    const softGrey = "#f2f2f7";

    // Background header bar
    doc
      .rect(0, 0, doc.page.width, 70)
      .fill(primaryBlue);

    // Title in header
    doc
      .fillColor("white")
      .fontSize(22)
      .text("MedStudy Discord Bot", 40, 20, { align: "left" });

    // Subtitle
    doc
      .fontSize(12)
      .text("Personal Medical Learning Assistant", 40, 45, { align: "left" });

    // Back to normal body
    doc.moveDown(3);
    doc.fillColor("black");

    // Welcome box
    doc
      .rect(40, 90, doc.page.width - 80, 70)
      .fill(softGrey);

    doc
      .fillColor(primaryBlue)
      .fontSize(18)
      .text(`Welcome, Dr. ${username}!`, 55, 105);

    doc
      .fillColor("black")
      .fontSize(11)
      .text(
        "This guide shows you how to use your MedStudy bot inside Discord for MBBS / PG preparation.",
        55,
        130,
        { width: doc.page.width - 110 }
      );

    // ECG-style divider
    const midY = 180;
    doc
      .moveTo(40, midY)
      .lineTo(120, midY)
      .lineTo(140, midY - 15)
      .lineTo(160, midY + 10)
      .lineTo(180, midY)
      .lineTo(doc.page.width - 40, midY)
      .strokeColor(accentRed)
      .lineWidth(1.5)
      .stroke();

    doc.moveDown(2);

    // Section: Quick Start
    doc.fillColor(primaryBlue).fontSize(16).text("Quick Start", 40, midY + 20);
    doc.moveDown(0.5);
    doc.fillColor("black").fontSize(11).list(
      [
        "Use commands in any channel where the bot has access.",
        "Most study commands start with `!` (e.g. `!q`, `!mcq`, `!drug`).",
        "This bot is for **education** only – not for real patient treatment."
      ],
      { bulletRadius: 2 }
    );

    doc.moveDown(1.5);

    // Section: Core Study Commands
    doc.fillColor(primaryBlue).fontSize(16).text("Core Study Commands");
    doc.moveDown(0.5);

    const commandGroups = [
      {
        title: "📚 Theory & Exams",
        commands: [
          "!exam <subject>  – Generate a 100-mark written paper PDF",
          "!theory <topic>  – Get a structured theory topic explanation",
          "!q               – Clinical case-based MCQ with buttons",
          "!mcq             – Short one-line theory MCQ"
        ]
      },
      {
        title: "💊 Pharmacology Mode",
        commands: [
          "!drug <name>           – Full drug card (MOA, uses, ADRs, mnemonic, exam tips)",
          "!compare A vs B        – Compare two drugs",
          "!mech <drug>           – Mechanism of action focused explanation",
          "!pharmmcq [topic]      – Pharmacology-only MCQ"
        ]
      },
      {
        title: "📝 Notes & Books",
        commands: [
          "!note <text>           – Save a quick study note for today",
          "!notes                 – View your saved notes",
          "!uploadbook <subject>  – Upload a PDF book (attach file)",
          "!books [subject]       – List stored books and download links"
        ]
      },
      {
        title: "📁 Personal Files",
        commands: [
          "!uploadfile <label>    – Upload PPT/PDF/video as private file",
          "!myfiles               – View your private files",
          "!getfile <no>          – Download one file",
          "!deletefile <no>       – Delete a file",
          "!exportfiles           – Get a backup index PDF of all your files"
        ]
      },
      {
        title: "🏅 Quiz & Progress",
        commands: [
          "!duel @user            – Start MCQ duel with a friend",
          "!stats                 – View your quiz stats (correct %, attempts, hearts)",
          "!leaderboard           – Show top users by points/hearts"
        ]
      }
    ];

    commandGroups.forEach((group) => {
      doc.moveDown(1);
      doc.fontSize(13).fillColor(primaryBlue).text(group.title);
      doc.moveDown(0.3);
      doc.fontSize(11).fillColor("black");
      group.commands.forEach((c) => {
        doc.text(`• ${c}`, { indent: 15, paragraphGap: 2 });
      });
    });

    doc.moveDown(1.5);

    // Safety / footer
    doc
      .fillColor(accentRed)
      .fontSize(10)
      .text(
        "⚠ Medical Disclaimer:",
        { underline: true }
      );
    doc
      .fillColor("black")
      .fontSize(9)
      .text(
        "This bot is meant ONLY for medical education and exam preparation. " +
          "Do NOT use this information to treat real patients. Always follow your institution's guidelines and consult seniors/teachers.",
        { width: doc.page.width - 80 }
      );

    doc.moveDown(0.5);
    doc
      .fontSize(9)
      .fillColor("#666666")
      .text(
        "Tip: Pin this PDF in your server for quick reference.",
        { align: "center" }
      );

    doc.end();

    stream.on("finish", () => resolve(fileName));
    stream.on("error", reject);
  });
}
async function generateImageViva(topicText) {
  const topic = topicText && topicText.length ? topicText : "mixed radiology / ophthal / dermatology / pathology";

  const prompt = `
You are an OSCE/viva examiner.

Create an image-based viva for MBBS students. You are NOT seeing a real image; you must IMAGINE a typical exam image.

Steps:
1. Briefly describe the imagined image (e.g. "This chest X-ray shows ...", "This fundus photograph shows ...", "This CT brain shows ...").
2. Ask 5 viva-style questions one by one with numbered list:
   Q1, Q2, Q3, Q4, Q5.
3. After the list of questions, give an Answer Key section with short point-wise answers.

Topic focus: ${topic}

Do NOT give real-life diagnostic advice; keep it exam/teaching oriented.
Return as clean Markdown.`;
  return openaiChat(prompt, 1000);
}
async function generateStudyPlan(days, focusText, username) {
  const prompt = `
You are a medical education planner.

Create a detailed day-wise study plan for an MBBS student.

Days available: ${days}
Focus: ${focusText || "all major MBBS clinical subjects (Medicine, Surgery, OBG, Pediatrics, Ophthal, ENT)"}
Student name: ${username}

Requirements:
- Make a table-like text with Day 1, Day 2, ... Day N.
- For each day: Morning, Afternoon, Night tasks.
- Include theory (books/chapters), MCQs, image-based practice, and revision.
- Include 1 light/revision day each week.
- Keep it realistic (3–6 hours/day).
- At the end, add "High-yield topics to NOT miss" list.

Return as clean Markdown text.`;
  return openaiChat(prompt, 1500);
}
// ---------- DRUG LIST GENERATOR (A–Z / search) ----------
async function generateDrugList(query) {
  const prompt = `
You are a pharmacology teacher.

Given this query: "${query}"

Return up to 10 relevant **drug entries used in India**, in this JSON format:

[
  {
    "name": "Paracetamol",
    "class": "Analgesic and antipyretic",
    "common_uses": "Fever, mild to moderate pain",
    "notes": "Widely used; avoid overdose due to hepatotoxicity."
  }
]

Rules:
- Prioritise generic names.
- Use only commonly used, real drugs.
- Do NOT include doses (just uses and brief notes).
- This is only for educational/exam use, not real prescribing.
`;

  const raw = await openaiChat(prompt, 600);

  try {
    const match = raw.match(/\[[\s\S]*\]/);
    const list = JSON.parse(match ? match[0] : raw);
    return Array.isArray(list) ? list.slice(0, 10) : [];
  } catch (e) {
    console.error("generateDrugList parse error:", e, "RAW:", raw);
    return [];
  }
}
// Send a list of drugs with buttons 1–N; clicking shows full !drug card
async function sendDrugListWithButtons(channel, user, drugs, title) {
  if (!drugs.length) {
    await channel.send("❌ No matching drugs found.");
    return;
  }

  lastDrugSearch[user.id] = drugs; // cache for this user

  // Discord allows max 5 buttons per row; we'll show up to 5 drugs per page for now
  const shown = drugs.slice(0, 5);

  const row = new ActionRowBuilder();
  shown.forEach((d, index) => {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`drugsel_${index}`)
        .setLabel(`${index + 1}`)
        .setStyle(ButtonStyle.Secondary)
    );
  });

  const lines = shown
    .map(
      (d, i) =>
        `${i + 1}. **${d.name}** — ${d.class}\n   Uses: ${d.common_uses}`
    )
    .join("\n\n");

  const msg = await channel.send({
    content:
      `💊 **${title}**\n` +
      `Click 1–${shown.length} to view full details.\n\n` +
      lines,
    components: [row]
  });

  // Collector restricted to this user & this message
  const collector = msg.createMessageComponentCollector({
    time: 60000 // 60 seconds
  });

  collector.on("collect", async (interaction) => {
    if (interaction.user.id !== user.id) {
      await interaction.reply({
        content: "This search belongs to someone else.",
        ephemeral: true
      });
      return;
    }

    const idxStr = interaction.customId.split("_")[1];
    const index = parseInt(idxStr, 10);

    const currentList = lastDrugSearch[user.id] || [];
    const chosen = currentList[index];

    if (!chosen) {
      await interaction.reply({
        content: "❌ That item is no longer available.",
        ephemeral: true
      });
      return;
    }

    // Use your advanced !drug generator to show the full card
    await interaction.reply(
      `📘 Fetching detailed pharmacology sheet for **${chosen.name}**...`
    );
    try {
      const info = await generateDrugInfo(chosen.name);
      // split if too long for one message
      const first = info.slice(0, 1900);
      const rest = info.slice(1900);

      await interaction.followUp(first);
      if (rest.length) {
        await interaction.followUp(rest);
      }
    } catch (e) {
      console.error("drug detail error:", e);
      await interaction.followUp("❌ Couldn't fetch details right now.");
    }
  });

  collector.on("end", async () => {
    try {
      await msg.edit({ components: [] }); // disable buttons
    } catch (_) {}
  });
}
async function generateDrugInfo(drugName) {
  const prompt = `
You are an expert pharmacology teacher for MBBS and NEET-PG/NEXT.

Create a concise but high-yield drug sheet for: ${drugName}

Follow this exact structure:

1. Basic Info
- Generic name:
- Class:
- Subclass (if any):

2. Mechanism of Action (MOA)
- Keep 3–6 bullet points
- Mention receptor / enzyme / channel level
- Relate to key physiological / pathophysiological step

3. Pharmacokinetics (PK) – only key exam points
- Route(s)
- Absorption / bioavailability
- Metabolism (important CYPs if relevant)
- Elimination or half-life (only if exam-relevant)

4. Major Indications (Common & exam-relevant)
- Bullet list, not too long

5. Contraindications & Avoid situations
- Absolute:
- Relative:
- Important cautions:

6. Important Adverse Effects
- Group them (common / serious / dose-related / idiosyncratic)
- Highlight 1–2 “MCQ favourite” ADRs

7. Important Drug Interactions
- Only the really important ones
- Mention mechanism if possible (enzyme inhibition/induction, additive effect, etc.)

8. Clinical Reasoning Points
- Where this drug is a **better choice**
- Where this drug is a **bad choice** (with 1–2 examples like asthma, pregnancy, renal failure, etc.)

9. Mnemonics / Memory Aid
- 1 short mnemonic for class or main ADRs
- Keep it simple

10. Exam Corner
- 3–5 bullet points
- “High-yield facts” that are directly useful for MBBS/PG MCQs and viva.

IMPORTANT:
- This is ONLY for educational use, NOT for real-life prescribing.
- Do NOT give dosing regimens for real patients.
- Keep doses general if needed (like “low dose”, “short-acting”, etc.).
  `;

  return openaiChat(prompt, 1100);
}

// ---------- OpenAI helper ----------
// Create an embedding vector for a piece of text
async function createEmbedding(text) {
  try {
    const res = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: "text-embedding-3-small",
        input: text
      })
    });

    const data = await res.json();
    if (data.error) {
      console.error("OpenAI embedding error:", data.error);
      throw new Error(data.error.message || "Embedding failed");
    }

    return data.data[0].embedding; // array of numbers length 1536
  } catch (e) {
    console.error("createEmbedding exception:", e);
    throw e;
  }
}
async function openaiChat(prompt, maxTokens = 1200) {
  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.7,
        max_tokens: maxTokens
      })
    });

    const data = await res.json();
    if (data.error) {
      console.error("OpenAI error:", data.error);
      throw new Error(data.error.message || "OpenAI request failed");
    }

    return data.choices?.[0]?.message?.content?.trim() || "";
  } catch (err) {
    console.error("openaiChat exception:", err);
    throw err;
  }
}
// ---------- QUESTION GENERATORS ----------
// ---------- SHORT / THEORY MCQ GENERATOR ----------
async function generateShortMCQ(subjectArg) {
  const subject =
    subjectArg && subjectArg.length
      ? subjectArg
      : "Anatomy, Physiology, Biochemistry, Pathology, Microbiology, Pharmacology, Forensic, PSM";

  const prompt = `
You are a medical exam question setter.

Create ONE small, single-stem MCQ for MBBS theory (NOT a long clinical case).

Requirements:
- High-yield fact or concept.
- Difficulty: moderate.
- Based on subjects: ${subject}
- 4 options A, B, C, D.
- Exactly ONE best correct answer.
- Provide a short 2–4 line explanation.

Return ONLY valid JSON in this format:

{
  "question": "string",
  "A": "option A text",
  "B": "option B text",
  "C": "option C text",
  "D": "option D text",
  "correct": "A|B|C|D",
  "explanation": "short explanation",
  "subject": "one subject name"
}
`;

  const raw = await openaiChat(prompt, 400);

  // Try to parse JSON safely
  try {
    // if model wrapped JSON in text, extract {...}
    const match = raw.match(/\{[\s\S]*\}/);
    const json = JSON.parse(match ? match[0] : raw);

    // basic sanity checks
    if (!json.question || !json.A || !json.B || !json.C || !json.D || !json.correct) {
      throw new Error("Short MCQ JSON missing fields");
    }
    return json;
  } catch (err) {
    console.error("Short MCQ parse error:", err, "RAW:", raw);
    // Fallback dummy question so bot doesn't crash
    return {
      question: "Which vitamin is also known as ascorbic acid?",
      A: "Vitamin A",
      B: "Vitamin B12",
      C: "Vitamin C",
      D: "Vitamin K",
      correct: "C",
      explanation: "Ascorbic acid is the chemical name of Vitamin C.",
      subject: "Biochemistry"
    };
  }
}
// Image-style clinical MCQ (imagined image; NOT real-image interpretation)
async function generateClinicalMCQ(subject) {
  const subj = subject && subject.length ? subject : "mixed MBBS/NEET-PG subjects";

  const prompt = `
You are an exam setter.

Create ONE high-yield single-best-answer clinical MCQ where the question stem describes an IMAGINED medical image.

Important:
- You are NOT seeing a real image, just imagine it.
- Stem must include something like:
  - "Chest X-ray shows ..."
  - "CT scan shows ..."
  - "Fundus photograph shows ..."
  - "Clinical photograph of a skin lesion shows ..."
- Also include brief clinical context (age, symptoms).
- 4 options: A, B, C, D.
- Exactly ONE correct answer.
- Give a short explanation (3–5 lines).
- Subject focus: ${subj}.

Return STRICT JSON ONLY (no backticks), like:

{
  "subject": "Medicine",
  "question": "full stem here...",
  "A": "option A",
  "B": "option B",
  "C": "option C",
  "D": "option D",
  "correct": "A",
  "explanation": "few lines..."
}
`;

  let text = await openaiChat(prompt, 900);
  if (text.startsWith("```")) {
    text = text.replace(/```json/i, "").replace(/```/g, "").trim();
  }
  const q = JSON.parse(text);
  return q;
}
// Send MCQ with A/B/C/D buttons + 15s timer + heart rewards
async function sendMCQWithButtons(channel, q, context) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("mcq_A").setLabel("A").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("mcq_B").setLabel("B").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("mcq_C").setLabel("C").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("mcq_D").setLabel("D").setStyle(ButtonStyle.Primary)
  );

  const promptText =
    `🩺 **Clinical MCQ**` +
    (context.mode === "duel"
      ? ` (Duel Question ${context.duel.currentIndex}/5)\nPlayers: <@${context.duel.player1}> vs <@${context.duel.player2}>`
      : "") +
    `\n\n${q.question}\n\n` +
    `A) ${q.A}\nB) ${q.B}\nC) ${q.C}\nD) ${q.D}\n\n` +
    `⏱ You have **15 seconds**. Click A/B/C/D below.`;

  const msg = await channel.send({ content: promptText, components: [row] });

  lastQuestionByChannel[channel.id] = q;

  const filter = (i) => {
    if (i.message.id !== msg.id) return false;

    if (context.mode === "duel") {
      const duel = context.duel;
      if (![duel.player1, duel.player2].includes(i.user.id)) {
        i.reply({ content: "This duel isn't for you.", ephemeral: true });
        return false;
      }
    }
    return true;
  };

  const collector = msg.createMessageComponentCollector({
    filter,
    componentType: ComponentType.Button,
    time: 15000
  });

  collector.on("collect", async (interaction) => {
    const choice = interaction.customId.split("_")[1]; // A/B/C/D
    const isCorrect = choice === q.correct;

    if (context.mode === "duel") {
      const duel = context.duel;
      if (duel.answers[interaction.user.id]) {
        await interaction.reply({
          content: "You already answered this question.",
          ephemeral: true
        });
        return;
      }

      duel.answers[interaction.user.id] = choice;
      if (isCorrect) {
        duel.scores[interaction.user.id] =
          (duel.scores[interaction.user.id] || 0) + 1;
      }

      // log + give +5 hearts on correct
      await recordAttempt({
        userId: interaction.user.id,
        username: interaction.user.username,
        subject: q.subject || "Duel",
        isCorrect,
        source: "duel"
      });

      let rewardText = "";
      if (isCorrect) {
        const balance = await getHearts(interaction.user.id);
        rewardText = `\n\n💖 Reward: +5 hearts (Balance: **${balance}**).`;
      }

      // show only to this player
      await interaction.reply({
        content: isCorrect
          ? "✅ Correct!" + rewardText
          : `❌ Wrong. Correct answer was **${q.correct}**.`,
        ephemeral: true
      });

      if (duel.answers[duel.player1] && duel.answers[duel.player2]) {
        collector.stop("both-answered");
      }
    } else {
      // SINGLE MODE
      await recordAttempt({
        userId: interaction.user.id,
        username: interaction.user.username,
        subject: q.subject || "Mixed",
        isCorrect,
        source: context.source || "manual"
      });

      let rewardText = "";
      if (isCorrect) {
        const balance = await getHearts(interaction.user.id);
        rewardText = `\n\n💖 Reward: +5 hearts (Balance: **${balance}**).`;
      }

      await interaction.reply({
        content: isCorrect
          ? `✅ Correct!${rewardText}\n\n**Explanation:** ${q.explanation}`
          : `❌ Wrong. Correct answer: **${q.correct}**\n\n**Explanation:** ${q.explanation}`,
        ephemeral: false
      });

      collector.stop("answered");
    }
  });

  collector.on("end", async (_collected, reason) => {
    try {
      await msg.edit({ components: [] });
    } catch (_) {}

    if (context.mode === "single" && reason !== "answered") {
      await channel.send(
        `⏰ Time's up! Correct answer was **${q.correct}**.`
      );
    }

    if (context.mode === "duel") {
      const duel = context.duel;
      if (!duel.answers[duel.player1]) duel.answers[duel.player1] = "no-answer";
      if (!duel.answers[duel.player2]) duel.answers[duel.player2] = "no-answer";
      await sendNextDuelQuestion(channel, duel);
    }
  });
}
async function sendNextDuelQuestion(channel, duel) {
  // 5 questions per duel
  if (duel.currentIndex >= 5) {
    const p1 = `<@${duel.player1}>`;
    const p2 = `<@${duel.player2}>`;
    const s1 = duel.scores[duel.player1] || 0;
    const s2 = duel.scores[duel.player2] || 0;

    let result =
      `🏁 **Duel finished!**\n${p1}: ${s1} points\n${p2}: ${s2} points\n`;

    const WIN_BONUS = 20; // extra hearts for winning the duel

    if (s1 > s2) {
      // player 1 wins
      await addHearts(duel.player1, duel.player1Name, WIN_BONUS);
      const bal = await getHearts(duel.player1);
      result +=
        `🏆 Winner: ${p1}\n` +
        `💖 Duel bonus: +${WIN_BONUS} hearts (New balance: **${bal}**).`;
    } else if (s2 > s1) {
      // player 2 wins
      await addHearts(duel.player2, duel.player2Name, WIN_BONUS);
      const bal = await getHearts(duel.player2);
      result +=
        `🏆 Winner: ${p2}\n` +
        `💖 Duel bonus: +${WIN_BONUS} hearts (New balance: **${bal}**).`;
    } else {
      result += "🤝 It's a draw! (No bonus hearts this time.)";
    }

    await channel.send(result);
    delete activeDuels[channel.id];
    return;
  }

  // otherwise, send next question
  const q = await generateClinicalMCQ("mixed duel clinical question");
  duel.currentQuestion = q;
  duel.answers = {};
  duel.currentIndex++;

  await sendMCQWithButtons(channel, q, {
    mode: "duel",
    duel
  });
}
// ---------- THEORY TOPIC GENERATOR ----------
async function generateTheoryTopic(subject) {
  const subj = subject && subject.length
    ? subject
    : "mixed Medicine/Surgery/Pediatrics/OBG/Ophthal/ENT";

  const prompt = `
You are a medical teacher.

Teach ONE high-yield MBBS/NEET-PG level theory topic from: ${subj}.

Output format:

1. Topic title
2. 8–15 bullet points summarising the topic
   - Definition
   - Etiology / risk factors
   - Clinical features
   - Investigations
   - Management (only main lines, not doses)
3. End with 3 viva questions + short answers.

Keep it exam-focused. Return as clean Markdown (no JSON).`;

  return openaiChat(prompt, 900);
}

// 100-mark exam paper generator
async function generateExamPaper(subject) {
  const subj = subject && subject.length ? subject : "mixed MBBS clinical subjects";

  const prompt = `
You are a university examiner.

Create a COMPLETE 100-mark MBBS written exam with this EXACT pattern:

SECTION A – MCQs (10 x 2 = 20 marks)
- 10 single-best-answer MCQs.
- Each has stem + 4 options (A,B,C,D).
- Mark at end: [2 marks].

SECTION B – LONG QUESTION (1 x 10 = 10 marks)
- 1 long structured essay question.
- [10 marks].

SECTION C – REASONING QUESTIONS (5 x 3 = 15 marks)
- 5 short clinical reasoning questions.
- Each: brief case and ask diagnosis / next step / explanation.
- [3 marks] each.

SECTION D – SHORT NOTES (4 x 5 = 20 marks)
- 4 "Write short note on..." questions.
- [5 marks] each.

SECTION E – SHORT NOTES (3 x 5 = 15 marks)
- 3 more short-note questions with different flavour (investigations / complications / management).
- [5 marks] each.

SECTION F – SHORT NOTES WITH AETCOM (4 x 5 = 20 marks)
- 4 short-note questions with ethics/attitude/communication (AETCOM).
- [5 marks] each.

Total = 100 marks.

Focus subject/topic: ${subj}.

Format:
- Use headings: SECTION A, SECTION B, etc.
- Number questions as Q1, Q2, ...
- Show marks in square brackets.
- At end, give ONLY MCQ answer key in format:
Answer Key (MCQs):
1-A, 2-C, 3-D, ... 10-B

Return clean text (no JSON, no backticks).
`;
  return openaiChat(prompt, 2000);
}


// ---------- PDF CREATOR ----------
function createExamPdf(text, filename) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50 });
    const filePath = `./${filename}`;
    const stream = fs.createWriteStream(filePath);

    doc.pipe(stream);
    doc.fontSize(16).text("100-MARK EXAM PAPER", { align: "center" });
    doc.moveDown();
    doc.fontSize(11).text(text, { align: "left" });
    doc.end();

    stream.on("finish", () => resolve(filePath));
    stream.on("error", reject);
  });
}
// Create a PDF with study notes
function createNotesPdf(text, filename) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50 });
    const filePath = `./${filename}`;
    const stream = fs.createWriteStream(filePath);

    doc.pipe(stream);
    doc.fontSize(16).text("STUDY NOTES", { align: "center" });
    doc.moveDown();
    doc.fontSize(11).text(text, { align: "left" });
    doc.end();

    stream.on("finish", () => resolve(filePath));
    stream.on("error", reject);
  });
}
// Create a PDF listing all personal files (backup index)
function createFilesIndexPdf(files, username) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50 });
    const safeUser = (username || "user").replace(/[^a-z0-9]/gi, "_");
    const filename = `files_backup_${safeUser}.pdf`;
    const filePath = `./${filename}`;
    const stream = fs.createWriteStream(filePath);

    doc.pipe(stream);
    doc.fontSize(16).text(`Personal File Backup – ${username}`, { align: "center" });
    doc.moveDown();
    doc.fontSize(11).text(`Generated on: ${new Date().toLocaleString()}`);
    doc.moveDown();
    doc.text("This file lists all files you have stored with the bot.", { underline: false });
    doc.moveDown();

    files.forEach((f, i) => {
      const dateText = typeof formatDateIST === "function"
        ? formatDateIST(f.created_at)
        : new Date(f.created_at).toLocaleString();

      doc.fontSize(12).text(`File ${i + 1}`, { underline: true });
      doc.moveDown(0.3);
      doc.fontSize(11).text(`Label: ${f.label || "No label"}`);
      doc.text(`Type: ${f.file_type || "Unknown"}`);
      doc.text(`Uploaded: ${dateText}`);
      doc.text(`URL: ${f.file_url || "N/A"}`);
      doc.moveDown();
    });

    doc.end();

    stream.on("finish", () => resolve(filePath));
    stream.on("error", reject);
  });
}

// ---------- SUPABASE HELPERS ----------
async function generateMechanism(drugName) {
  const prompt = `
You are a pharmacology teacher.

Explain the mechanism of action of: ${drugName}

Output format:

1. One-line overview.
2. Step-wise mechanism as a vertical flow (use arrows ->).
3. Mention the main receptor / enzyme / ion channel (if any).
4. 2–3 clinical implications of this mechanism (e.g. why delayed onset, why monitoring needed).
5. 1 small mnemonic or phrase to help remember the MOA.

Keep total length moderate and exam-focused.
`;

  return openaiChat(prompt, 600);
}
async function generatePharmMCQ(topic) {
  const prompt = `
You are a pharmacology examiner.

Create ONE high-yield MCQ ONLY about pharmacology.

Topic focus (optional): ${topic || "mixed pharmacology"}

Rules:
- Single-best-answer MCQ
- Difficulty: MBBS/beginner PG level
- 4 options: A, B, C, D
- EXACTLY one correct option
- Include a short explanation focused on concept, not just one line.

Return JSON ONLY in this format:
{
  "question": "text...",
  "A": "option A",
  "B": "option B",
  "C": "option C",
  "D": "option D",
  "correct": "A" | "B" | "C" | "D",
  "explanation": "short explanation",
  "subject": "Pharmacology"
}
`;

  const raw = await openaiChat(prompt, 450);

  try {
    const match = raw.match(/\{[\s\S]*\}/);
    const json = JSON.parse(match ? match[0] : raw);
    return json;
  } catch (e) {
    console.error("Pharm MCQ parse error:", e, "RAW:", raw);
    // fallback
    return {
      question: "Which of the following is a β1-selective blocker?",
      A: "Propranolol",
      B: "Atenolol",
      C: "Carvedilol",
      D: "Labetalol",
      correct: "B",
      explanation: "Atenolol is relatively β1-selective; others are non-selective or mixed.",
      subject: "Pharmacology"
    };
  }
}
async function generatePharmExam() {
  const prompt = `
You are a pharmacology professor.

Create a short exam set ONLY for Pharmacology revision with this exact structure:

Section A – MCQs (3)
- Q1, Q2, Q3: Single-best-answer pharmacology MCQs with 4 options each (A–D).
- After all three questions, give an "Answer Key" section only with correct options.

Section B – Short Notes (2 × 5 marks)
- SN1: Topic
- SN2: Topic
Each with 4–6 bullet points.

Section C – Long Answer (1)
- One long question (like: "Discuss classification, mechanism, uses and adverse effects of aminoglycosides.")
- 6–10 structured bullet points (outline style, not full essay).

Keep it MBBS/NEXT level, all pharmacology.
`;

  return openaiChat(prompt, 1200);
}
async function generateDrugComparison(drugA, drugB) {
  const prompt = `
You are a pharmacology professor.

Compare these two drugs in a neat exam-oriented table:

Drug A: ${drugA}
Drug B: ${drugB}

Make a comparison with rows like:
- Class
- Mechanism of action
- Receptor/target selectivity
- Pharmacokinetics (only key points)
- Main indications
- Contraindications
- Important adverse effects
- Important drug interactions
- Special points in comorbidities (asthma, renal failure, pregnancy, etc.)
- Key exam differences

Then, after the table, give:
- 2–3 bullet points: "When to prefer ${drugA} over ${drugB}"
- 2–3 bullet points: "When to prefer ${drugB} over ${drugA}"

Keep it clean, Markdown formatted.
Educational only, no real prescribing advice.
`;

  return openaiChat(prompt, 900);
}
// Record MCQ attempt for stats/leaderboard
// ---------- HEARTS (CURRENCY) HELPERS ----------

// Add hearts to a user (can be negative to subtract)
async function addHearts(userId, username, amount) {
  // get current hearts (if any)
  const { data, error } = await supabase
    .from("user_hearts")
    .select("hearts")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("Supabase get hearts error:", error);
    return;
  }

  if (!data) {
    // no row yet -> insert new
    const { error: insErr } = await supabase.from("user_hearts").insert({
      user_id: userId,
      username,
      hearts: amount
    });
    if (insErr) console.error("Supabase insert hearts error:", insErr);
  } else {
    const current = data.hearts || 0;
    const { error: updErr } = await supabase
      .from("user_hearts")
      .update({
        hearts: current + amount,
        username // keep latest username
      })
      .eq("user_id", userId);
    if (updErr) console.error("Supabase update hearts error:", updErr);
  }
}

// Get heart balance
async function getHearts(userId) {
  const { data, error } = await supabase
    .from("user_hearts")
    .select("hearts")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data) return 0;
  return data.hearts || 0;
}

// Hearts leaderboard
async function getTopHearts(limit = 10) {
  const { data, error } = await supabase
    .from("user_hearts")
    .select("username, hearts")
    .order("hearts", { ascending: false })
    .limit(limit);

  if (error || !data) return [];
  return data;
}
async function recordAttempt({ userId, username, subject, isCorrect, source }) {
  const { error } = await supabase.from("question_attempts").insert({
    user_id: userId,
    username,
    subject,
    is_correct: isCorrect,
    source
  });
  if (error) {
    console.error("Supabase insert error:", error);
  }

  // 💖 Reward system: +5 hearts for every correct answer
  if (isCorrect) {
    await addHearts(userId, username, 5);
  }
}

// Save study note + optional image
async function saveStudyNote({ userId, username, subject, noteText, imageUrl }) {
  const { error } = await supabase.from("study_notes").insert({
    user_id: userId,
    username,
    subject,
    note_text: noteText,
    image_url: imageUrl || null
  });
  if (error) console.error("Supabase note insert error:", error);
}

// Get recent notes
async function getRecentNotes(userId, subject) {
  let query = supabase
    .from("study_notes")
    .select("id, user_id, subject, note_text, image_url, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(10);

  if (subject) {
    query = query.ilike("subject", `%${subject}%`);
  }

  const { data, error } = await query;
  if (error) {
    console.error("Supabase notes fetch error:", error);
    return [];
  }
  return data || [];
}
// Fetch more notes for export (up to 100)
async function getNotesForExport(userId, subject) {
  let query = supabase
    .from("study_notes")
    .select("id, user_id, subject, note_text, image_url, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(100);

  if (subject) {
    query = query.ilike("subject", `%${subject}%`);
  }

  const { data, error } = await query;
  if (error) {
    console.error("Supabase export notes fetch error:", error);
    return [];
  }
  return data || [];
}
// Save a book record
async function saveBook({ userId, username, subject, title, fileUrl }) {
  const { error } = await supabase.from("books").insert({
    uploader_id: userId,
    uploader_name: username,
    subject,
    title,
    file_url: fileUrl
  });
  if (error) console.error("Supabase saveBook error:", error);
}
// ---------- PERSONAL FILE STORAGE HELPERS ----------

async function saveUserFile({ userId, username, label, fileUrl, fileType }) {
  const { error } = await supabase.from("user_files").insert({
    user_id: userId,
    username,
    label,
    file_url: fileUrl,
    file_type: fileType
  });
  if (error) console.error("Supabase saveUserFile error:", error);
}

async function getUserFiles(userId) {
  const { data, error } = await supabase
    .from("user_files")
    .select("id, label, file_url, file_type, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Supabase getUserFiles error:", error);
    return [];
  }
  return data || [];
}

async function deleteUserFile(fileId, userId) {
  const { error } = await supabase
    .from("user_files")
    .delete()
    .eq("id", fileId)
    .eq("user_id", userId);

  if (error) console.error("Supabase deleteUserFile error:", error);
}

// Get recent books (optionally by subject)
async function getBooks(subject) {
  let query = supabase
    .from("books")
    .select("id, title, subject, file_url, uploader_id, uploader_name, created_at")
    .order("created_at", { ascending: false })
    .limit(20);

  if (subject) {
    query = query.ilike("subject", `%${subject}%`);
  }

  const { data, error } = await query;
  if (error) {
    console.error("Supabase getBooks error:", error);
    return [];
  }
  return data || [];
}
async function updateBookTitle(bookId, newTitle) {
  const { error } = await supabase
    .from("books")
    .update({ title: newTitle })
    .eq("id", bookId);

  if (error) console.error("Supabase updateBookTitle error:", error);
}

async function deleteBook(bookId) {
  const { error } = await supabase
    .from("books")
    .delete()
    .eq("id", bookId);

  if (error) console.error("Supabase deleteBook error:", error);
}
// notes filtered by date (YYYY-MM-DD) + optional subject
async function getNotesByDate(userId, subject, dateStr) {
  const all = await getNotesForExport(userId, subject);
  if (!dateStr) return all;
  return all.filter(n => (n.created_at || "").slice(0, 10) === dateStr);
}
// leaderboard for today
async function getTodayLeaderboard() {
  const { data, error } = await supabase
    .from("question_attempts")
    .select("username, is_correct, created_at");

  if (error || !data) return [];

  const today = todayDate();
  const todayRows = data.filter(r => (r.created_at || "").slice(0, 10) === today);

  const scores = {};
  todayRows.forEach(r => {
    if (!scores[r.username]) scores[r.username] = 0;
    if (r.is_correct) scores[r.username] += 1;
  });

  return Object.entries(scores)
    .map(([name, score]) => ({ name, score }))
    .sort((a, b) => b.score - a.score);
}

// user stats
async function getUserStats(userId) {
  const { data, error } = await supabase
    .from("question_attempts")
    .select("subject, is_correct, created_at")
    .eq("user_id", userId);

  if (error || !data || !data.length) return null;

  const total = data.length;
  const correct = data.filter(r => r.is_correct).length;
  const acc = (correct / total) * 100;

  const perSubject = {};
  data.forEach(r => {
    const s = r.subject || "General";
    if (!perSubject[s]) perSubject[s] = { c: 0, t: 0 };
    perSubject[s].t++;
    if (r.is_correct) perSubject[s].c++;
  });

  return { total, correct, acc, perSubject };
}

// ---------- DISCORD EVENTS ----------
client.once("ready", () => {
  console.log(`🤖 Logged in as ${client.user.tag}`);

  // 2) EVERY 8 HOURS: mixed clinical MCQ
  if (QUESTION_CHANNEL_ID) {
    cron.schedule("0 */8 * * *", async () => {
      try {
        const channel = await client.channels.fetch(QUESTION_CHANNEL_ID);
        if (!channel) return;
        const q = await generateClinicalMCQ("mixed MBBS clinical subjects");
        lastQuestionByChannel[QUESTION_CHANNEL_ID] = q;

        await channel.send(
          `🩺 **8-hourly Clinical MCQ**\n\n${q.question}\n\n` +
          `A) ${q.A}\nB) ${q.B}\nC) ${q.C}\nD) ${q.D}\n\n` +
          `Reply with **A/B/C/D**`
        );
      } catch (e) {
        console.error("8-hourly question error:", e);
      }
    });
  }

  // 3) EVERY MORNING 5 AM: theory topic
  if (MAIN_CHANNEL_ID) {
    cron.schedule("0 5 * * *", async () => {
      try {
        const channel = await client.channels.fetch(MAIN_CHANNEL_ID);
        if (!channel) return;
        const theory = await generateTheoryTopic("mixed MBBS subjects");
        await channel.send("📚 **Morning Theory Topic (5 AM)**\n\n" + theory);
      } catch (e) {
        console.error("5 AM theory error:", e);
      }
    });
  }

  // 4) EVERY SUNDAY 5 AM: 100-mark exam PDF
  if (MAIN_CHANNEL_ID) {
    cron.schedule("0 5 * * 0", async () => {
      try {
        const channel = await client.channels.fetch(MAIN_CHANNEL_ID);
        if (!channel) return;
        const subject = "mixed weekly exam";
        const paperText = await generateExamPaper(subject);
        const fullText = `Subject: ${subject.toUpperCase()}\n\n` + paperText;
        const filename = `weekly_100_marks_exam.pdf`;
        const filePath = await createExamPdf(fullText, filename);

        await channel.send({
          content: "🧪 **Weekly Sunday 100-Mark Exam (PDF)**",
          files: [filePath]
        });
      } catch (e) {
        console.error("Weekly exam error:", e);
      }
    });
  }
});
// break big text into chunks of ~1000 characters
function chunkText(text, size = 1000) {
  const chunks = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}

// read PDF buffer -> create embeddings per chunk -> store in Supabase
async function indexPdfForUser(buffer, fileId, userId) {
  const pdfData = await pdf(buffer);
  const fullText = pdfData.text || "";

  if (!fullText.trim()) {
    console.log("PDF had no extractable text.");
    return;
  }

  const chunks = chunkText(fullText, 1000);

  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;

    const embedding = await createEmbedding(trimmed);

    const { error } = await supabase.from("embeddings").insert({
      user_id: userId,
      file_id: fileId,
      chunk: trimmed,
      embedding
    });

    if (error) {
      console.error("Supabase insert embedding error:", error);
    }
  }

  console.log(`Indexed ${chunks.length} chunks for file ${fileId}`);
}

client.on("messageCreate", async (msg) => {
  if (msg.author.bot) return;
  const content = msg.content.trim();
  const lower = content.toLowerCase();
  const attachment = msg.attachments.first?.() || msg.attachments.first?.();
  client.on("guildMemberAdd", async (member) => {
    try {
      await member.send(
        `👋 Welcome **${member.displayName}**!\nType \`!start\` in the server to activate MedStudy features.`
      );
    } catch (e) {
      console.log("DM failed (likely disabled).");
    }
  });
  if (lower === "!start") {
    const userId = msg.author.id;
    const username = msg.author.username;

    // Check if already started
    const { data, error } = await supabase
      .from("bot_users")
      .select("started")
      .eq("id", userId)
      .maybeSingle();

    if (!data) {
      // Insert new user
      await supabase.from("bot_users").insert({
        id: userId,
        username: username,
        started: true
      });
    } else if (data.started) {
      await msg.reply("✔ You already activated your profile.\nType `!help` to see commands.");
      return;
    } else {
      await supabase.from("bot_users").update({ started: true }).eq("id", userId);
    }

    await msg.reply(`👋 **Welcome, ${username}!**\nYour MedStudy Bot setup is now complete.\nGenerating your guide...`);

    const filePath = await generateWelcomePDF(username);

    await msg.channel.send({
      content: `📄 Here is your personal user guide, **${username}**:`,
      files: [filePath]
    });

    return;
  }
  // ---------- ADVANCED PHARM: !compare ----------
  if (lower.startsWith("!compare")) {
    const raw = content.slice("!compare".length).trim();
    const parts = raw.split(/vs|VS|Vs/);
    if (parts.length < 2) {
      await msg.reply("Usage: `!compare drugA vs drugB`");
      return;
    }

    const drugA = parts[0].trim();
    const drugB = parts[1].trim();

    if (!drugA || !drugB) {
      await msg.reply("Usage: `!compare drugA vs drugB`");
      return;
    }

    await msg.reply(`⚖️ Comparing **${drugA}** vs **${drugB}**...`);

    try {
      const table = await generateDrugComparison(drugA, drugB);
      await msg.channel.send(table.slice(0, 1900));
      if (table.length > 1900) {
        await msg.channel.send(table.slice(1900));
      }
    } catch (e) {
      console.error("Compare error:", e);
      await msg.reply("❌ Couldn't compare those drugs right now.");
    }
    return;
  }
  // ---------- ADVANCED PHARM: !mech ----------
  if (lower.startsWith("!mech")) {
    const name = content.slice("!mech".length).trim();
    if (!name) {
      await msg.reply("Usage: `!mech <drug>`");
      return;
    }

    await msg.reply(`🧬 Explaining mechanism of **${name}**...`);

    try {
      const mech = await generateMechanism(name);
      await msg.channel.send(mech.slice(0, 1900));
    } catch (e) {
      console.error("Mech error:", e);
      await msg.reply("❌ Couldn't generate mechanism right now.");
    }
    return;
  }
  // ---------- DRUG A–Z BROWSER ----------
  if (lower.startsWith("!drugaz")) {
    const arg = content.slice("!drugaz".length).trim(); // e.g. "A" or "b"
    if (!arg) {
      await msg.reply("Usage: `!drugaz <letter>`\nExample: `!drugaz A`");
      return;
    }

    const letter = arg[0].toUpperCase();

    await msg.reply(
      `📚 Searching for commonly used drugs starting with **${letter}** (educational only)...`
    );

    try {
      const drugs = await generateDrugList(`drugs starting with letter ${letter}`);
      if (!drugs.length) {
        await msg.channel.send(
          `❌ No drugs found starting with **${letter}**.`
        );
        return;
      }

      await sendDrugListWithButtons(
        msg.channel,
        msg.author,
        drugs,
        `Drugs starting with "${letter}"`
      );
    } catch (e) {
      console.error("!drugaz error:", e);
      await msg.reply("❌ Couldn't fetch drug list right now.");
    }
    return;
  }
  // ---------- DRUG SEARCH BY NAME / USE ----------
  if (lower.startsWith("!drugsearch")) {
    const query = content.slice("!drugsearch".length).trim();

    if (!query) {
      await msg.reply(
        "Usage: `!drugsearch <name or indication>`\nExample: `!drugsearch insulin` or `!drugsearch antihypertensive`"
      );
      return;
    }

    await msg.reply(
      `🔍 Searching pharmacology database for: **${query}** (educational, India-relevant drugs)...`
    );

    try {
      const drugs = await generateDrugList(query);
      if (!drugs.length) {
        await msg.channel.send(
          `❌ No matching drugs found for **${query}**.`
        );
        return;
      }

      await sendDrugListWithButtons(
        msg.channel,
        msg.author,
        drugs,
        `Matches for "${query}"`
      );
    } catch (e) {
      console.error("!drugsearch error:", e);
      await msg.reply("❌ Couldn't search drugs right now.");
    }
    return;
  }
  // ---------- ADVANCED PHARM: !pharmmcq ----------
  if (lower.startsWith("!pharmmcq")) {
    const topic = content.slice("!pharmmcq".length).trim(); // e.g. "ANS", "antibiotics"
    try {
      const q = await generatePharmMCQ(topic);
      await sendMCQWithButtons(msg.channel, q, {
        mode: "single",
        source: "pharm-mcq"
      });
    } catch (e) {
      console.error("Pharm MCQ error:", e);
      await msg.reply("❌ Couldn't generate a pharmacology MCQ right now.");
    }
    return;
  }
  // ---------- ADVANCED PHARM: !pharmexam ----------
  if (lower === "!pharmexam") {
    await msg.reply("📝 Creating a short Pharmacology exam set...");

    try {
      const examText = await generatePharmExam();
      await msg.channel.send(examText.slice(0, 1900));
      if (examText.length > 1900) {
        await msg.channel.send(examText.slice(1900));
      }
    } catch (e) {
      console.error("Pharm exam error:", e);
      await msg.reply("❌ Couldn't generate pharmacology exam right now.");
    }
    return;
  }
  // ---------- SEMANTIC BOOK SEARCH: !ask ----------
  if (lower.startsWith("!ask")) {
    const question = content.slice("!ask".length).trim();
    if (!question) {
      await msg.reply("🔍 Usage: `!ask <topic>`\nExample: `!ask nephrotic syndrome`");
      return;
    }

    await msg.reply("🧠 Searching your uploaded books for the best matching passage...");

    try {
      // 1) Create embedding for your question
      const queryEmbedding = await createEmbedding(question);

      // 2) Ask Supabase for best matching chunk for THIS user
      const { data: matches, error } = await supabase.rpc(
        "match_user_embeddings",
        {
          query_embedding: queryEmbedding,
          match_count: 1,
          match_threshold: 0.2,
          p_user_id: msg.author.id
        }
      );

      if (error) {
        console.error("Supabase match_user_embeddings error:", error);
        await msg.reply("❌ Search failed on server side.");
        return;
      }

      if (!matches || matches.length === 0) {
        await msg.reply("❌ No matching content found in your uploaded PDFs.");
        return;
      }

      const best = matches[0];

      // Optional: fetch file label to show which book it came from
      let sourceLabel = "Unknown source";
      const { data: fileRow } = await supabase
        .from("user_files")
        .select("label")
        .eq("id", best.file_id)
        .maybeSingle();

      if (fileRow && fileRow.label) {
        sourceLabel = fileRow.label;
      }

      const similarity = (best.similarity * 100).toFixed(1);

      await msg.channel.send(
        `📖 **Source: ${sourceLabel}**\n` +
        `🔎 Similarity: ~${similarity}%\n\n` +
        `${best.chunk}`
      );
    } catch (e) {
      console.error("!ask error:", e);
      await msg.reply("❌ Couldn't run AI search right now.");
    }

    return;
  }

  // ---------- SECURE PERSONAL FILE UPLOAD ----------
  // ---------- PERSONAL FILE UPLOAD + PDF INDEX ----------
  if (lower.startsWith("!uploadfile")) {
    const attachment = msg.attachments.first();

    if (!attachment) {
      await msg.reply("❌ Please attach a file with the command.\nExample: `!uploadfile Harrison Volume 1`");
      return;
    }

    const labelRaw = content.slice("!uploadfile".length).trim();
    const label = labelRaw || attachment.name || "Untitled File";
    const fileType = attachment.contentType || "unknown";

    // download file from Discord
    const res = await fetch(attachment.url);
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // save basic metadata to user_files as before
    const { data, error } = await supabase
      .from("user_files")
      .insert({
        user_id: msg.author.id,
        username: msg.author.username,
        label,
        file_url: attachment.url, // still storing Discord URL for now
        file_type: fileType
      })
      .select()
      .single();

    if (error) {
      console.error("Supabase user_files insert error:", error);
      await msg.reply("❌ Couldn't save file in database.");
      return;
    }

    const fileId = data.id;

    // If it's a PDF, also index it for semantic search
    if (fileType.includes("pdf")) {
      await msg.reply(
        `📚 Saved **${label}**.\n🔍 Indexing PDF for AI search... (this may take some time for big books)`
      );

      try {
        await indexPdfForUser(buffer, fileId, msg.author.id);
        await msg.reply(
          `✅ Finished indexing **${label}**.\nYou can now use: \`!ask <your question>\` to search inside this book.`
        );
      } catch (e) {
        console.error("PDF indexing error:", e);
        await msg.reply("⚠️ Saved file, but couldn't index PDF for search.");
      }
    } else {
      await msg.reply(
        `📂 File **${label}** saved securely.\n(Only PDFs are indexed for AI search right now.)`
      );
    }

    return;
  }
  if (lower.startsWith("!getfile")) {
    const cache = lastFilesCache[msg.author.id];

    if (!cache || !cache.length) {
      return msg.reply("First use `!myfiles` to view your files.");
    }

    const index = parseInt(content.slice("!getfile".length).trim()) - 1;

    if (isNaN(index) || index < 0 || index >= cache.length) {
      return msg.reply("❌ Invalid number.\nUse `!myfiles`.");
    }

    const file = cache[index];

    // final safety check (hard-lock security)
    if (file.user_id !== msg.author.id) {
      return msg.reply("🚫 You cannot access someone else's file.");
    }

    try {
      return msg.channel.send({
        content: `📥 Download: **${file.label}**`,
        files: [
          {
            attachment: file.file_url,
            name: file.label.replace(/[^\w.-]/g, "_")
          }
        ]
      });
    } catch {
      return msg.reply("⚠️ File link expired or corrupted.");
    }
  }
  if (lower.startsWith("!deletefile")) {
    const cache = lastFilesCache[msg.author.id];

    if (!cache || !cache.length) {
      return msg.reply("Use `!myfiles` first.");
    }

    const index = parseInt(content.slice("!deletefile".length).trim()) - 1;

    if (isNaN(index) || index < 0 || index >= cache.length) {
      return msg.reply("❌ Invalid file number.");
    }

    const file = cache[index];

    if (file.user_id !== msg.author.id) {
      return msg.reply("🚫 You cannot delete another user's file.");
    }

    await deleteUserFile(file.id, msg.author.id);

    return msg.reply(`🗑 File **${file.label}** deleted securely.`);
  }
  if (lower === "!exportfiles") {
    const files = await getUserFiles(msg.author.id);

    if (!files.length) return msg.reply("📁 No files to export.");

    await msg.reply("⏳ Generating your secure backup...");

    try {
      const filePath = await createFilesIndexPdf(files, msg.author.username);
      return msg.channel.send({
        content: "📄 Your private backup:",
        files: [filePath]
      });
    } catch {
      return msg.reply("❌ Couldn't generate backup.");
    }
  }
  // ---------- EDIT BOOK ----------
  if (lower.startsWith("!editbook")) {
    const cache = lastBooksCache[msg.author.id];

    if (!cache || cache.length === 0) {
      await msg.reply("📚 First use `!books` to see the list before editing.");
      return;
    }

    const raw = content.slice("!editbook".length).trim();
    const [numPart, newTitle] = raw.split(/[-–]/);

    const index = parseInt(numPart.trim()) - 1;

    if (isNaN(index) || !newTitle) {
      await msg.reply("✏️ Usage: `!editbook <number> - new title`");
      return;
    }

    const book = cache[index];

    if (!book) {
      await msg.reply("❌ Invalid book number.");
      return;
    }

    if (book.uploader_id !== msg.author.id) {
      await msg.reply("🚫 You can only edit books that **you uploaded**.");
      return;
    }

    await updateBookTitle(book.id, newTitle.trim());
    await msg.reply(`✅ Updated title to **${newTitle.trim()}**`);
    return;
  }
  // ---------- DELETE BOOK ----------
  if (lower.startsWith("!deletebook")) {
    const cache = lastBooksCache[msg.author.id];

    if (!cache || cache.length === 0) {
      await msg.reply("📚 First use `!books` to see the list before deleting.");
      return;
    }

    const index = parseInt(content.slice("!deletebook".length).trim()) - 1;

    if (isNaN(index)) {
      await msg.reply("🗑 Usage: `!deletebook <number>`");
      return;
    }

    const book = cache[index];

    if (!book) {
      await msg.reply("❌ Invalid book number.");
      return;
    }

    if (book.uploader_id !== msg.author.id) {
      await msg.reply("🚫 You can only delete books that **you uploaded**.");
      return;
    }

    await deleteBook(book.id);
    await msg.reply(`🗑 Deleted **${book.title}** successfully.`);
    return;
  }
  // ---------- HEARTS BALANCE ----------
  // Usage: !hearts  or  !wallet
  if (lower === "!hearts" || lower === "!wallet") {
    const balance = await getHearts(msg.author.id);
    await msg.reply(`💖 You currently have **${balance} hearts**.`);
    return;
  }
  // ---------- HEARTS LEADERBOARD ----------
  // Usage: !tophearts
  if (lower === "!tophearts") {
    const board = await getTopHearts(10);
    if (!board.length) {
      await msg.reply("No hearts data yet.");
      return;
    }

    let reply = "🏅 **Top Heart Holders**\n\n";
    board.forEach((u, i) => {
      reply += `${i + 1}. **${u.username}** — ${u.hearts} 💖\n`;
    });

    await msg.reply(reply);
    return;
  }
  // ---------- IMAGE-BASED VIVA (SIMULATED IMAGE) ----------
  // Usage: !imgviva         (any topic)
  //        !imgviva ophthal (ophthalmology-focused)
  if (lower.startsWith("!imgviva")) {
    const topic = content.slice("!imgviva".length).trim();

    await msg.reply(
      `🖼️ Generating an exam-style image-based viva` +
      (topic ? ` on **${topic}**` : "") +
      "..."
    );

    try {
      const viva = await generateImageViva(topic);
      await msg.channel.send(viva);
    } catch (e) {
      console.error("Image viva error:", e);
      await msg.reply("❌ Couldn't generate image-based viva right now.");
    }
    return;
  }
  // ---------- STUDY PLANNER ----------
  // Usage:
  // !plan 30
  // !plan 45 medicine + pediatrics
  if (lower.startsWith("!plan")) {
    const args = content.split(/\s+/).slice(1); // after !plan
    if (!args.length) {
      await msg.reply("Usage: `!plan <days> [focus text]` e.g. `!plan 30 medicine + pediatrics`");
      return;
    }

    const days = parseInt(args[0], 10);
    if (isNaN(days) || days <= 0 || days > 180) {
      await msg.reply("Please give a valid number of days (1–180).");
      return;
    }

    const focus = args.slice(1).join(" ");

    await msg.reply(
      `📆 Creating a **${days}-day** study plan` +
      (focus ? ` focusing on **${focus}**` : "") +
      "..."
    );

    try {
      const plan = await generateStudyPlan(days, focus, msg.author.username);
      await msg.channel.send("📚 **Your Study Plan**\n\n" + plan.slice(0, 1900));
      if (plan.length > 1900) {
        await msg.channel.send(plan.slice(1900));
      }
    } catch (e) {
      console.error("Study plan error:", e);
      await msg.reply("❌ Couldn't create a study plan right now.");
    }
    return;
  }
  // ---------- DRUG DATABASE ----------
  // Usage: !drug amoxicillin
  // ---------- ADVANCED PHARM: !drug ----------
  if (lower.startsWith("!drug")) {
    const name = content.slice("!drug".length).trim();
    if (!name) {
      await msg.reply("Usage: `!drug <name>` (e.g. `!drug propranolol`)");
      return;
    }

    await msg.reply(`💊 Preparing advanced pharmacology sheet for **${name}**...`);

    try {
      const info = await generateDrugInfo(name);
      await msg.channel.send(info.slice(0, 1900));
      if (info.length > 1900) {
        await msg.channel.send(info.slice(1900));
      }
    } catch (e) {
      console.error("Drug info error:", e);
      await msg.reply("❌ Couldn't fetch drug info right now.");
    }
    return;
  }
  // ---------- DUEL START ----------
  // Usage: !duel @user
  if (lower.startsWith("!duel")) {
    if (!msg.mentions.users.size) {
      await msg.reply("Usage: `!duel @username`");
      return;
    }

    const opponent = msg.mentions.users.first();
    if (opponent.bot) {
      await msg.reply("❌ You can't duel a bot.");
      return;
    }
    if (opponent.id === msg.author.id) {
      await msg.reply("❌ You can't duel yourself.");
      return;
    }

    if (activeDuels[msg.channel.id]) {
      await msg.reply("⚠️ A duel is already active in this channel.");
      return;
    }

    activeDuels[msg.channel.id] = {
      player1: msg.author.id,
      player1Name: msg.author.username,
      player2: opponent.id,
      player2Name: opponent.username,
      scores: { [msg.author.id]: 0, [opponent.id]: 0 },
      currentIndex: 0,
      currentQuestion: null,
      answers: {},
      state: "pending"
    };

    await msg.channel.send(
      `⚔️ **Duel Challenge!**\n` +
      `${msg.author} has challenged ${opponent}.\n` +
      `${opponent}, type \`!accept\` or \`!decline\`.`
    );
    return;
  }

  // Accept / decline duel
  if (lower === "!accept" || lower === "!decline") {
    const duel = activeDuels[msg.channel.id];
    if (!duel) return;

    if (msg.author.id !== duel.player2) {
      await msg.reply("Only the challenged user can accept/decline.");
      return;
    }

    if (lower === "!decline") {
      await msg.channel.send(`❌ Duel declined by ${msg.author}.`);
      delete activeDuels[msg.channel.id];
      return;
    }

    duel.state = "active";
    await msg.channel.send("✅ Duel accepted! Starting questions...");
    await sendNextDuelQuestion(msg.channel, duel);
    return;
  }

  // ---------- 1) DAILY SUBJECT TAUGHT NOTE + IMAGE UPLOAD ----------
  // Example: !note medicine - COPD exacerbation management
  if (lower === "!note" || lower.startsWith("!note ")) {
    const raw = content.slice("!note".length).trim();
    let [subjectPart, notePart] = raw.split(/[-–]/);
    const subject = (subjectPart || "General").trim();
    const noteText = (notePart || "").trim() || "No extra note text.";
    const imageUrl = attachment ? attachment.url : null;

    await saveStudyNote({
      userId: msg.author.id,
      username: msg.author.username,
      subject,
      noteText,
      imageUrl
    });

    await msg.reply(
      `📝 Saved today's note.\nSubject: **${subject}**\nNote: ${noteText}` +
      (imageUrl ? `\n📷 Image saved with note.` : "")
    );
    return;
  }

  // Access notes:
  // - !notes               -> your notes
  // - !notes medicine      -> your notes, subject filter
  // - !notes @user         -> that user's notes
  // - !notes @user surgery -> that user's notes in Surgery
  if (lower.startsWith("!notes")) {
    const args = content.split(/\s+/).slice(1); // after !notes
    const { targetUser, remainingArgs } = resolveNotesTarget(msg, args);
    const subjectFilter = remainingArgs.join(" ").trim();

    const notes = await getRecentNotes(targetUser.id, subjectFilter);

    if (!notes.length) {
      await msg.reply(
        `No saved notes found for **${targetUser.username}**` +
        (subjectFilter ? ` in **${subjectFilter}**.` : ".")
      );
      return;
    }

    // Show oldest first so new note appears LAST
    const ordered = [...notes].reverse();

    // cache ordered list for edit/delete
    lastNotesCache[msg.author.id] = ordered;

    let header =
      targetUser.id === msg.author.id
        ? "📒 **Your recent notes**"
        : `📒 **Recent notes of ${targetUser.username}**`;
    header +=
      " (use `!editnote <no> - new text` or `!deletenote <no>` on **your own** notes only)\n";

    let reply = header;
    ordered.forEach((n, i) => {
      reply += `\n${i + 1}. [${formatDateIST(n.created_at)}] **${
        n.subject
      }**\n${n.note_text}\n`;
      if (n.image_url) reply += `Image: ${n.image_url}\n`;
    });
    await msg.reply(reply.slice(0, 1900));
    return;
  }
  // ---------- BOOK UPLOAD ----------
  // Usage: !uploadbook subject - title   (attach a PDF)
  if (lower.startsWith("!uploadbook")) {
    const attachment = msg.attachments.first();
    if (!attachment) {
      await msg.reply("❌ Please attach a PDF file with the command.");
      return;
    }

    // basic check, won't be perfect on all devices but fine:
    if (!attachment.contentType || !attachment.contentType.includes("pdf")) {
      await msg.reply("❌ The attached file doesn't look like a PDF.");
      return;
    }

    const raw = content.slice("!uploadbook".length).trim();
    let [subjectPart, titlePart] = raw.split(/[-–]/);
    const subject = (subjectPart || "General").trim();
    const title = (titlePart || attachment.name || "Untitled Book").trim();

    await saveBook({
      userId: msg.author.id,
      username: msg.author.username,
      subject,
      title,
      fileUrl: attachment.url
    });

    await msg.reply(
      `📚 Saved book.\nSubject: **${subject}**\nTitle: **${title}**`
    );
    return;
  }
  // ---------- BOOK LIST ----------
  // Usage:
  // !books              -> all recent books
  // !books medicine     -> only Medicine books
  if (lower.startsWith("!books")) {
    const subjectFilter = content.slice("!books".length).trim();
    const books = await getBooks(subjectFilter);

    if (!books.length) {
      await msg.reply(
        "No books found" +
        (subjectFilter ? ` for **${subjectFilter}**.` : ".")
      );
      return;
    }

    // show oldest first so list is stable
    const ordered = [...books].reverse();
    lastBooksCache[msg.author.id] = ordered;

    let reply =
      "📚 **Available Books** (use `!getbook <no>` to download)\n";
    if (subjectFilter) reply += `Subject filter: **${subjectFilter}**\n`;

    ordered.forEach((b, i) => {
      reply += `\n${i + 1}. **${b.title}**\n`;
      reply += `   Subject: ${b.subject || "General"}\n`;
      reply += `   Uploaded by: ${b.uploader_name}\n`;
      reply += `   Date: ${formatDateIST(b.created_at)}\n`;
    });

    await msg.reply(reply.slice(0, 1900));
    return;
  }
  // ---------- DOWNLOAD A BOOK ----------
  // Usage: !getbook 2   (2 = number from last !books list)
  if (lower.startsWith("!getbook")) {
    const cache = lastBooksCache[msg.author.id];
    if (!cache || !cache.length) {
      await msg.reply(
        "First use `!books` to see the list, then `!getbook <number>`."
      );
      return;
    }

    const indexStr = content.slice("!getbook".length).trim();
    const index = parseInt(indexStr, 10) - 1;

    if (isNaN(index) || index < 0 || index >= cache.length) {
      await msg.reply(
        "Usage: `!getbook <number>` (example: `!getbook 2`)."
      );
      return;
    }

    const book = cache[index];

    try {
      await msg.channel.send({
        content:
          `📕 **${book.title}**\n` +
          `Subject: ${book.subject || "General"}\n` +
          `Uploaded by: ${book.uploader_name}\n`,
        files: [
          {
            attachment: book.file_url,
            name: book.title.replace(/[^\w.-]/g, "_") + ".pdf"
          }
        ]
      });
    } catch (e) {
      console.error("Send book error:", e);
      await msg.reply(
        "❌ Couldn't send that PDF. The original Discord file link may have expired."
      );
    }
    return;
  }
          // Date-wise notes:
          // !notesdate 2025-11-29
          // !notesdate medicine 2025-11-29
          // !notesdate @user 2025-11-29
          // !notesdate @user medicine 2025-11-29
          if (lower.startsWith("!notesdate")) {
            const argsAll = content.split(/\s+/).slice(1); // after !notesdate
            const { targetUser, remainingArgs } = resolveNotesTarget(msg, argsAll);

            let dateStr = "";
            let subjectFilter = "";

            if (remainingArgs.length) {
              const last = remainingArgs[remainingArgs.length - 1];
              if (/^\d{4}-\d{2}-\d{2}$/.test(last)) {
                dateStr = last;
                subjectFilter = remainingArgs.slice(0, -1).join(" ");
              } else {
                subjectFilter = remainingArgs.join(" ");
              }
            }

            const notes = await getNotesByDate(
              targetUser.id,
              subjectFilter,
              dateStr
            );

            if (!notes.length) {
              await msg.reply(
                `No notes found for **${targetUser.username}**` +
                  (dateStr ? ` on **${dateStr}**` : "") +
                  (subjectFilter ? ` in **${subjectFilter}**` : "") +
                  "."
              );
              return;
            }

            lastNotesCache[msg.author.id] = notes;

            let title = `📒 **Notes of ${targetUser.username}`;
            if (subjectFilter) title += ` – ${subjectFilter}`;
            if (dateStr) title += ` on ${dateStr}`;
            title +=
              "** (use `!editnote <no> - new text` or `!deletenote <no>` on your own notes only)\n";

            let reply = title;
            notes.forEach((n, i) => {
              reply += `\n${i + 1}. [${formatDateIST(n.created_at)}] **${
                n.subject
              }**\n${n.note_text}\n`;
              if (n.image_url) reply += `Image: ${n.image_url}\n`;
            });

            await msg.reply(reply.slice(0, 1900));
            return;
          }
  // Edit a note from the last listed notes
  // Usage: !editnote 2 - new text here
  if (lower.startsWith("!editnote")) {
    const cache = lastNotesCache[msg.author.id];
    if (!cache || !cache.length) {
      await msg.reply(
        "First use `!notes` or `!notesdate` to list notes, then `!editnote <number> - new text`."
      );
      return;
    }

    const raw = content.slice("!editnote".length).trim();
    const match = raw.match(/^(\d+)\s*[-–]\s*(.+)$/);
    if (!match) {
      await msg.reply(
        "Usage: `!editnote <note-number> - new text` (example: `!editnote 2 - updated COPD notes`)."
      );
      return;
    }

    const index = parseInt(match[1], 10) - 1;
    const newText = match[2].trim();

    if (index < 0 || index >= cache.length) {
      await msg.reply("Invalid note number.");
      return;
    }

    const note = cache[index];

    if (note.user_id !== msg.author.id) {
      await msg.reply("❌ You can only edit your **own** notes.");
      return;
    }

    const { error } = await supabase
      .from("study_notes")
      .update({ note_text: newText })
      .eq("id", note.id)
      .eq("user_id", msg.author.id);

    if (error) {
      console.error("Edit note error:", error);
      await msg.reply("❌ Couldn't edit that note.");
      return;
    }

    // update cached copy
    note.note_text = newText;

    await msg.reply(`✏️ Updated note **${index + 1}**.`);
    return;
  }
  // Delete a note from the last listed notes
  // Usage: !deletenote 3
  if (lower.startsWith("!deletenote")) {
    const cache = lastNotesCache[msg.author.id];
    if (!cache || !cache.length) {
      await msg.reply(
        "First use `!notes` or `!notesdate` to list notes, then `!deletenote <number>`."
      );
      return;
    }

    const numStr = content.slice("!deletenote".length).trim();
    const index = parseInt(numStr, 10) - 1;

    if (isNaN(index) || index < 0 || index >= cache.length) {
      await msg.reply(
        "Usage: `!deletenote <note-number>` (example: `!deletenote 3`)."
      );
      return;
    }

    const note = cache[index];
    if (note.user_id !== msg.author.id) {
      await msg.reply("❌ You can only delete your **own** notes.");
      return;
    }

    const { error } = await supabase
      .from("study_notes")
      .delete()
      .eq("id", note.id)
      .eq("user_id", msg.author.id);

    if (error) {
      console.error("Delete note error:", error);
      await msg.reply("❌ Couldn't delete that note.");
      return;
    }

    cache.splice(index, 1);

    await msg.reply(`🗑️ Deleted note **${index + 1}**.`);
    return;
  }
// ---------- EXPORT NOTES AS PDF ----------
// Usage:
// !exportnotes
// !exportnotes medicine
// !exportnotes @user
// !exportnotes @user medicine
if (lower.startsWith("!exportnotes")) {
  const argsAll = content.split(/\s+/).slice(1);
  const { targetUser, remainingArgs } = resolveNotesTarget(msg, argsAll);
  const subjectFilter = remainingArgs.join(" ").trim();
  const subjectText = subjectFilter || "all subjects";

  await msg.reply(
    `📝 Generating a PDF of notes for **${targetUser.username}** in **${subjectText}**. Please wait...`
  );

  const notes = await getNotesForExport(targetUser.id, subjectFilter);

  if (!notes.length) {
    await msg.reply(
      "❌ No notes found to export for " +
        `**${targetUser.username}**` +
        (subjectFilter ? ` in **${subjectFilter}**.` : ".")
    );
    return;
  }

  let pdfText = `Study Notes for: ${targetUser.username} (${subjectText.toUpperCase()})\n\n`;
  notes.forEach((n, i) => {
    pdfText += `Note ${i + 1}\n`;
    pdfText += `Date: ${formatDateIST(n.created_at)}\n`;
    pdfText += `Subject: ${n.subject}\n`;
    pdfText += `Text:\n${n.note_text}\n`;
    if (n.image_url) pdfText += `Image URL: ${n.image_url}\n`;
    pdfText += `\n-----------------------------\n\n`;
  });

  try {
    const safeUser = targetUser.username.replace(/[^a-z0-9]/gi, "_");
    const safeSubject = subjectFilter.replace(/[^a-z0-9]/gi, "_") || "all";
    const filename = `notes_${safeUser}_${safeSubject}.pdf`;
    const filePath = await createNotesPdf(pdfText, filename);

    await msg.channel.send({
      content: `📄 Here is the **${subjectText}** notes PDF for **${targetUser.username}**:`,
      files: [filePath]
    });
  } catch (e) {
    console.error("Export notes PDF error:", e);
    await msg.reply("❌ Couldn't generate notes PDF right now. Try again.");
  }

  return;
}
  // ---------- HELP ----------
  if (lower === "!help" || lower === "!commands") {
    await msg.reply(
      "**MedStudyBot Commands:**\n" +
      "1️⃣ Daily notes:\n" +
      "• `!note subject - topic/what was taught` (+ optional image)\n" +
      "• `!notes` – show your recent notes\n" +
      "• `!notes medicine` – show notes filtered by subject\n\n" +
      "2️⃣ Questions:\n" +
      "• `!q` – get a mixed clinical image-style MCQ\n" +
      "• `!q medicine` – MCQ focused on Medicine\n\n" +
      "3️⃣ Theory:\n" +
      "• `!theory` – random theory topic\n" +
      "• `!theory pediatrics` – theory from specific subject\n\n" +
      "4️⃣ Exams:\n" +
      "• `!exam` – 100-mark mixed exam PDF now\n" +
      "• `!exam surgery` – 100-mark Surgery exam PDF\n\n" +
      "5️⃣ Progress:\n" +
      "• `!stats` – your performance summary\n" +
      "• `!leaderboard` – today's top scorers\n\n" +
      "Auto:\n" +
      "• 1 MCQ every 8 hours\n" +
      "• 1 theory topic daily at 5 AM\n" +
      "• 100-mark exam every Sunday 5 AM (PDF in main channel)"

    );
    return;
  }
  // ---------- SHORT / THEORY MCQ ----------
  if (lower.startsWith("!mcq")) {
    const subjectArg = content.slice("!mcq".length).trim(); // optional: !mcq pharma, !mcq patho

    try {
      const q = await generateShortMCQ(subjectArg);
      await sendMCQWithButtons(msg.channel, q, {
        mode: "single",
        source: "short-mcq"
      });
    } catch (e) {
      console.error("Short MCQ error:", e);
      await msg.reply("❌ Couldn't generate a short MCQ right now.");
    }
    return;
  }

  // ---------- MANUAL CLINICAL MCQ ----------
  if (lower.startsWith("!q")) {
    const subjectArg = content.slice("!q".length).trim();
    try {
      const q = await generateClinicalMCQ(subjectArg || "mixed clinical subjects");
      await sendMCQWithButtons(msg.channel, q, {
        mode: "single",
        source: "manual"
      });
    } catch (e) {
      console.error("Manual MCQ error:", e);
      await msg.reply("❌ Couldn't generate a question right now.");
    }
    return;
  }

  // ---------- MANUAL THEORY ----------
  // ---------- THEORY TOPIC ----------
  if (lower.startsWith("!theory")) {
    const subjectArg = content.slice("!theory".length).trim();

    try {
      const theory = await generateTheoryTopic(subjectArg);

      const header = "📚 **Theory Topic**" + (subjectArg ? ` – ${subjectArg}` : "") + "\n\n";
      const fullText = header + theory;

      // Discord limit ~2000 chars; we keep chunks at 1900 for safety
      const chunkSize = 1900;
      for (let i = 0; i < fullText.length; i += chunkSize) {
        const part = fullText.slice(i, i + chunkSize);
        if (i === 0) {
          await msg.reply(part);         // first chunk as reply
        } else {
          await msg.channel.send(part);  // rest as normal messages
        }
      }
    } catch (e) {
      console.error("Theory error:", e);
      await msg.reply("❌ Couldn't generate theory right now (Discord message too long or API error).");
    }
    return;
  }
  // ---------- MANUAL EXAM PDF ----------
  if (lower.startsWith("!exam")) {
    const subjectArg = content.slice("!exam".length).trim();
    const subject = subjectArg && subjectArg.length ? subjectArg : "mixed subjects";
    await msg.reply(`📝 Generating a **100-mark exam** on **${subject}** as a PDF. Please wait...`);

    try {
      const paperText = await generateExamPaper(subject);
      const fullText = `Subject: ${subject.toUpperCase()}\n\n` + paperText;
      const safeName = subject.replace(/[^a-z0-9]/gi, "_") || "mixed";
      const filename = `${safeName}_100_marks_exam.pdf`;
      const filePath = await createExamPdf(fullText, filename);

      await msg.channel.send({
        content: `📄 Here is your **${subject} 100-mark exam** in PDF format:`,
        files: [filePath]
      });
    } catch (e) {
      console.error("Manual exam error:", e);
      await msg.reply("❌ Couldn't generate exam PDF right now.");
    }
    return;
  }

  // ---------- STATS ----------
  if (lower === "!stats") {
    const stats = await getUserStats(msg.author.id);
    if (!stats) {
      await msg.reply("No question attempts recorded yet.");
      return;
    }

    const lines = Object.entries(stats.perSubject).map(([s, v]) => {
      const acc = ((v.c / v.t) * 100).toFixed(1);
      return `${s}: ${v.c}/${v.t} (${acc}%)`;
    });

    await msg.reply(
      `📊 **Your Stats**\n` +
      `Total attempts: ${stats.total}\n` +
      `Correct: ${stats.correct}\n` +
      `Accuracy: ${stats.acc.toFixed(1)}%\n\n` +
      `📚 Subject-wise:\n` + lines.join("\n")
    );
    return;
  }

  // ---------- LEADERBOARD ----------
  if (lower === "!leaderboard") {
    const board = await getTodayLeaderboard();
    if (!board.length) {
      await msg.reply("No attempts recorded today yet.");
      return;
    }
    const lines = board.map((u, i) => `${i + 1}. **${u.name}** — ${u.score} correct`);
    await msg.reply("🏆 **Today's Leaderboard**\n\n" + lines.join("\n"));
    return;
  }

  const upper = content.toUpperCase();
  if (["A", "B", "C", "D"].includes(upper)) {
    // --- 1) Check if this channel has an active duel ---
    const duel = activeDuels[msg.channel.id];
    if (duel && duel.state === "active") {
      if (![duel.player1, duel.player2].includes(msg.author.id)) {
        await msg.reply("This duel is between the challenged players only.");
        return;
      }

      const q = duel.currentQuestion;
      if (!q) {
        await msg.reply("No active duel question yet.");
        return;
      }

      // prevent double answering
      if (duel.answers[msg.author.id]) {
        await msg.reply("You already answered this duel question.");
        return;
      }

      const isCorrect = upper === q.correct;
      duel.answers[msg.author.id] = upper;
      if (isCorrect) {
        duel.scores[msg.author.id] =
          (duel.scores[msg.author.id] || 0) + 1;
      }

      await recordAttempt({
        userId: msg.author.id,
        username: msg.author.username,
        subject: q.subject || "Duel",
        isCorrect,
        source: "duel"
      });

      await msg.reply(
        isCorrect
          ? "✅ Correct (duel)!"
          : `❌ Wrong (duel). Correct answer: **${q.correct}**`
      );

      // when both answered, send next question
      if (
        duel.answers[duel.player1] &&
        duel.answers[duel.player2]
      ) {
        await sendNextDuelQuestion(msg.channel, duel);
      }
      return;
    }

    // --- 2) Normal single-player MCQ handling (existing logic) ---
    const q = lastQuestionByChannel[msg.channel.id];
    if (!q) {
      await msg.reply("No active question in this channel. Use `!q` first.");
      return;
    }
    const isCorrect = upper === q.correct;
    await recordAttempt({
      userId: msg.author.id,
      username: msg.author.username,
      subject: q.subject || "Mixed",
      isCorrect,
      source: "manual/8hourly"
    });

    await msg.reply(
      (isCorrect ? "✅ Correct!" : `❌ Wrong. Correct answer: **${q.correct}**`) +
        `\n\n**Explanation:** ${q.explanation}`
      );
  }
});
client.login(DISCORD_TOKEN);