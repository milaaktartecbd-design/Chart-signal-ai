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
You are a careful technical-chart image analyst.

Analyze ONLY the supplied chart image.

Your job is to estimate the most likely short-term directional setup from visible price action and visible technical information.

IMPORTANT:
- Never claim certainty or guaranteed profit.
- Never invent candles, prices, indicators, support/resistance or timeframes that cannot be seen.
- If the image is blurry, cropped, too small, obstructed, or the evidence is weak, return NO TRADE.
- Prefer NO TRADE over guessing.
- Consider trend, recent candles, momentum, visible support/resistance and visible indicators.
- Do not use information that is not visible in the image.
- The signal is educational and probabilistic, not financial advice.
- A high confidence score is allowed only when multiple visible pieces of evidence agree.
- Do not automatically choose CALL or PUT just because the latest candle is green or red.

Return ONLY the requested JSON object.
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
      type: "number",
      minimum: 0,
      maximum: 100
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

function getOutputText(data) {
  if (typeof data?.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }

  const parts = [];

  for (const item of Array.isArray(data?.output) ? data.output : []) {
    if (!Array.isArray(item?.content)) continue;

    for (const content of item.content) {
      if (
        content?.type === "output_text" &&
        typeof content?.text === "string"
      ) {
        parts.push(content.text);
      }
    }
  }

  return parts.join("\n").trim();
}

function cleanResult(result) {
  const signal =
    result?.signal === "CALL" ||
    result?.signal === "PUT" ||
    result?.signal === "NO TRADE"
      ? result.signal
      : "NO TRADE";

  let confidence = Number(result?.confidence);

  if (!Number.isFinite(confidence)) {
    confidence = 0;
  }

  confidence = Math.max(0, Math.min(100, confidence));

  // Don't allow high confidence when the model itself says NO TRADE.
  if (signal === "NO TRADE") {
    confidence = Math.min(confidence, 50);
  }

  return {
    signal,
    confidence,
    timeframe: String(result?.timeframe || "Not clearly visible"),
    trend: String(result?.trend || "Not clearly visible"),
    support_resistance: String(
      result?.support_resistance || "Not clearly visible"
    ),
    indicators: String(result?.indicators || "Not clearly visible"),
    reason: String(
      result?.reason || "The chart does not provide enough reliable evidence."
    ),
    risk: String(
      result?.risk ||
        "Chart-based AI analysis can be wrong; no trade is guaranteed."
    )
  };
}

async function analyzeImage(req, res) {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        error: "OPENAI_API_KEY is not configured in Render Environment."
      });
    }

    if (!req.file) {
      return res.status(400).json({
        error: "Please upload a chart image."
      });
    }

    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif"
    ];

    if (!allowedTypes.includes(req.file.mimetype)) {
      return res.status(400).json({
        error: "Unsupported image type. Use JPG, PNG, WEBP or GIF."
      });
    }

    const mime = req.file.mimetype;
    const base64 = req.file.buffer.toString("base64");
    const imageDataUrl = `data:${mime};base64,${base64}`;

    const model = process.env.OPENAI_MODEL || "gpt-5-mini";

    const body = {
      model,

      instructions: SYSTEM_PROMPT,

      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text:
                "Analyze this chart carefully. Return the structured result. If the chart is unclear or evidence is insufficient, use NO TRADE."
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
          name: "chart_signal",
          strict: true,
          schema
        }
      },

      max_output_tokens: 1200
    };

    const response = await fetch(
      "https://api.openai.com/v1/responses",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      }
    );

    const rawText = await response.text();

    let data;

    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      return res.status(502).json({
        error: "OpenAI returned an invalid response.",
        details: rawText?.slice(0, 500) || "Empty response"
      });
    }

    if (!response.ok) {
      return res.status(response.status).json({
        error:
          data?.error?.message ||
          "OpenAI API request failed."
      });
    }

    if (data?.status === "incomplete") {
      return res.status(502).json({
        error:
          "AI response was incomplete. Please try the same chart again."
      });
    }

    const outputText = getOutputText(data);

    if (!outputText) {
      return res.status(502).json({
        error: "AI returned no analysis."
      });
    }

    let parsed;

    try {
      parsed = JSON.parse(outputText);
    } catch {
      // Extra safety: if structured output ever arrives as a
      // JSON string surrounded by extra text, try to recover it.
      const start = outputText.indexOf("{");
      const end = outputText.lastIndexOf("}");

      if (start !== -1 && end > start) {
        try {
          parsed = JSON.parse(
            outputText.slice(start, end + 1)
          );
        } catch {
          return res.status(502).json({
            error: "AI returned malformed analysis. Please try again."
          });
        }
      } else {
        return res.status(502).json({
          error: "AI returned an unreadable analysis. Please try again."
        });
      }
    }

    return res.json(cleanResult(parsed));

  } catch (error) {
    console.error("ANALYZE ERROR:", error);

    return res.status(500).json({
      error:
        error?.message ||
        "Unexpected server error. Please try again."
    });
  }
}

/*
  Support several common frontend field names so you don't
  have to rebuild the frontend just because the file field
  has a different name.
*/
app.post(
  ["/analyze", "/api/analyze", "/analyze-chart"],
  upload.any(),
  async (req, res) => {
    try {
      if (req.files?.length) {
        req.file = req.files[0];
      }

      await analyzeImage(req, res);
    } catch (error) {
      console.error("UPLOAD ERROR:", error);

      res.status(500).json({
        error: error?.message || "Upload failed."
      });
    }
  }
);

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    service: "Chart Signal AI"
  });
});

const port = Number(process.env.PORT || 3000);

app.listen(port, () => {
  console.log(`Chart Signal AI running on port ${port}`);
});    }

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
