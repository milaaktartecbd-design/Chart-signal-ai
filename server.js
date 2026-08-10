import express from "express";
import multer from "multer";

const app = express();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 8 * 1024 * 1024
  }
});

app.use(express.static("public"));

const SYSTEM_PROMPT = `
You are a cautious technical-chart image analyst.

Analyze ONLY what is visibly present in the supplied chart screenshot.

Do not claim certainty, guaranteed profit, or 100% accuracy.
Do not invent indicators, candle values, prices, or timeframes that cannot be seen.

Return ONLY valid JSON in exactly this format:

{
  "signal": "CALL" | "PUT" | "NO TRADE",
  "confidence": number,
  "timeframe": string,
  "trend": string,
  "support_resistance": string,
  "indicators": string,
  "reason": string,
  "risk": string
}

Use "NO TRADE" when the screenshot is unclear or there is not enough visible evidence.

The signal is an educational directional assessment, not a guaranteed trading signal.
`;

function extractOutputText(data) {
  // New Responses API usually provides output_text.
  if (typeof data.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }

  // Fallback: extract text from output content.
  if (Array.isArray(data.output)) {
    const parts = [];

    for (const item of data.output) {
      if (!Array.isArray(item.content)) continue;

      for (const content of item.content) {
        if (typeof content.text === "string") {
          parts.push(content.text);
        }
      }
    }

    const text = parts.join("\n").trim();

    if (text) return text;
  }

  return "";
}

function parseJson(text) {
  // Remove markdown code fences if the model returned them.
  let cleaned = text
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  // First attempt: direct JSON.
  try {
    return JSON.parse(cleaned);
  } catch {}

  // Second attempt: find the JSON object inside surrounding text.
  const match = cleaned.match(/\{[\s\S]*\}/);

  if (!match) {
    throw new Error("AI did not return valid JSON.");
  }

  return JSON.parse(match[0]);
}

app.post("/api/analyze", upload.single("chart"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        error: "No chart image was uploaded."
      });
    }

    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        error: "OPENAI_API_KEY is not configured."
      });
    }

    const mime = req.file.mimetype || "image/jpeg";
    const base64 = req.file.buffer.toString("base64");

    const body = {
      model: process.env.OPENAI_MODEL || "gpt-5-mini",
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: SYSTEM_PROMPT
            },
            {
              type: "input_image",
              image_url: `data:${mime};base64,${base64}`
            }
          ]
        }
      ]
    };

    const response = await fetch(
      "https://api.openai.com/v1/responses",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      }
    );

    const rawText = await response.text();

    let data;

    try {
      data = JSON.parse(rawText);
    } catch {
      return res.status(502).json({
        error: "OpenAI returned an invalid response."
      });
    }

    if (!response.ok) {
      return res.status(response.status).json({
        error:
          data?.error?.message ||
          "OpenAI API request failed."
      });
    }

    const text = extractOutputText(data);

    if (!text) {
      return res.status(502).json({
        error: "AI returned an empty response."
      });
    }

    let parsed;

    try {
      parsed = parseJson(text);
    } catch (e) {
      return res.status(502).json({
        error: e.message
      });
    }

    // Keep confidence between 0 and 100.
    const confidence = Number(parsed.confidence);

    parsed.confidence = Number.isFinite(confidence)
      ? Math.max(0, Math.min(100, confidence))
      : 0;

    // Prevent unexpected signal values.
    if (!["CALL", "PUT", "NO TRADE"].includes(parsed.signal)) {
      parsed.signal = "NO TRADE";
    }

    res.json(parsed);

  } catch (e) {
    console.error(e);

    res.status(500).json({
      error: e?.message || "Unexpected server error."
    });
  }
});

app.get("/health", (req, res) => {
  res.json({
    ok: true
  });
});

const port = Number(process.env.PORT || 3000);

app.listen(port, () => {
  console.log(`Chart Signal AI running on port ${port}`);
});
