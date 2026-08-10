import express from "express";
import multer from "multer";

const app = express();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 12 * 1024 * 1024
  },
  fileFilter: (req, file, cb) => {
    const allowed = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif"
    ];

    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Please upload JPG, PNG, WEBP or GIF image."));
    }
  }
});

app.use(express.static("public"));

const SYSTEM_PROMPT = `
You are a careful technical chart image analyst.

Analyze ONLY the chart information that is visibly present in the uploaded image.

Your job:
1. Identify the visible market direction.
2. Estimate the current trend.
3. Identify visible support and resistance if possible.
4. Identify visible indicators only if they can actually be seen.
5. Give a directional educational assessment.

Important:
- Never invent prices, candles, indicators or timeframes.
- If the chart is unclear, use "NO TRADE".
- Do not claim guaranteed profit or 100% accuracy.
- Do not pretend certainty.
- The signal is only an educational chart assessment.
- Prefer "NO TRADE" when evidence is insufficient.

Return the result using the required JSON schema.
`;

const schema = {
  type: "object",
  additionalProperties: false,
  properties: {
    signal: {
      type: "string",
      enum: ["CALL", "PUT", "NO TRADE"]
    },
    confidence: {
      type: "number"
    },
    timeframe: {
      type: "string"
    },
    trend: {
      type: "string"
    },
    support_resistance: {
      type: "string"
    },
    indicators: {
      type: "string"
    },
    reason: {
      type: "string"
    },
    risk: {
      type: "string"
    }
  },
  required: [
    "signal",
    "confidence",
    "timeframe",
    "trend",
    "support_resistance",
    "indicators",
    "reason",
    "risk"
  ]
};

app.post("/api/analyze", upload.single("chart"), async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        error: "OPENAI_API_KEY is missing on Render."
      });
    }

    if (!req.file) {
      return res.status(400).json({
        error: "Please upload a chart image."
      });
    }

    const mime = req.file.mimetype;
    const base64 = req.file.buffer.toString("base64");

    const imageDataUrl = `data:${mime};base64,${base64}`;

    const body = {
      model: process.env.OPENAI_MODEL || "gpt-5-mini",

      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text:
                SYSTEM_PROMPT +
                "\n\nAnalyze this uploaded chart image carefully."
            },
            {
              type: "input_image",
              image_url: imageDataUrl,
              detail: "high"
            }
          ]
        }
      ],

      text: {
        format: {
          type: "json_schema",
          name: "chart_analysis",
          strict: true,
          schema
        }
      }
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

    const raw = await response.text();

    if (!response.ok) {
      let errorMessage = raw;

      try {
        const errorJson = JSON.parse(raw);
        errorMessage =
          errorJson?.error?.message ||
          errorJson?.message ||
          raw;
      } catch {}

      return res.status(response.status).json({
        error: errorMessage
      });
    }

    let data;

    try {
      data = JSON.parse(raw);
    } catch {
      return res.status(502).json({
        error: "OpenAI returned an invalid response."
      });
    }

    /*
      Responses API normally provides output_text.
      We still safely extract text if needed.
    */

    let text = data?.output_text || "";

    if (!text) {
      const parts = [];

      for (const item of data?.output || []) {
        if (item?.type === "message") {
          for (const content of item?.content || []) {
            if (
              content?.type === "output_text" &&
              typeof content.text === "string"
            ) {
              parts.push(content.text);
            }
          }
        }
      }

      text = parts.join("");
    }

    if (!text.trim()) {
      return res.status(502).json({
        error: "AI returned an empty result."
      });
    }

    let result;

    try {
      result = JSON.parse(text);
    } catch {
      /*
        Extra protection against malformed JSON.
        Try to extract the first JSON object.
      */

      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");

      if (start !== -1 && end !== -1 && end > start) {
        try {
          result = JSON.parse(text.slice(start, end + 1));
        } catch {
          return res.status(502).json({
            error: "AI result could not be converted to JSON."
          });
        }
      } else {
        return res.status(502).json({
          error: "AI returned an incomplete result."
        });
      }
    }

    /*
      Keep confidence between 0 and 100.
    */

    let confidence = Number(result.confidence);

    if (!Number.isFinite(confidence)) {
      confidence = 0;
    }

    confidence = Math.max(0, Math.min(100, confidence));

    result.confidence = Math.round(confidence);

    /*
      Final validation.
    */

    if (!["CALL", "PUT", "NO TRADE"].includes(result.signal)) {
      result.signal = "NO TRADE";
    }

    result.timeframe = String(result.timeframe || "Unknown");
    result.trend = String(result.trend || "Unclear");
    result.support_resistance =
      String(result.support_resistance || "Not clearly visible");
    result.indicators =
      String(result.indicators || "Not clearly visible");
    result.reason =
      String(result.reason || "Insufficient visible evidence.");
    result.risk =
      String(result.risk || "High uncertainty. Use caution.");

    return res.json(result);

  } catch (error) {
    console.error("ANALYZE ERROR:", error);

    return res.status(500).json({
      error: error?.message || "Unexpected server error."
    });
  }
});

/*
  Multer / upload errors
*/

app.use((err, req, res, next) => {
  if (err) {
    console.error("UPLOAD ERROR:", err);

    return res.status(400).json({
      error: err.message || "Image upload failed."
    });
  }

  next();
});

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    service: "Chart Signal AI"
  });
});

const PORT = Number(process.env.PORT || 3000);

app.listen(PORT, () => {
  console.log(`Chart Signal AI running on port ${PORT}`);
});
