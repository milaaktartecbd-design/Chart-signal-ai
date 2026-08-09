import express from "express";
import multer from "multer";
import fs from "fs";

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }
});

app.use(express.static("public"));

const SYSTEM_PROMPT = `
You are a cautious technical-chart image analyst.
Analyze ONLY what is visibly present in the supplied screenshot.
Do not claim certainty, guaranteed profit, or a 100% accurate prediction.
Do not invent indicators or candle values that cannot be seen.
Return valid JSON only with:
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
Use NO TRADE when the screenshot is unclear or evidence conflicts.
The signal is an educational directional assessment, not financial advice.
`;

app.post("/api/analyze", upload.single("chart"), async (req,res)=>{
  try {
    if (!req.file) return res.status(400).json({error:"No chart image uploaded."});
    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({error:"OPENAI_API_KEY is not configured on the server."});
    }

    const mime = req.file.mimetype || "image/jpeg";
    const base64 = req.file.buffer.toString("base64");

    const body = {
      model: process.env.OPENAI_MODEL || "gpt-5-mini",
      input: [{
        role: "user",
        content: [
          { type:"input_text", text: SYSTEM_PROMPT + "\nAnalyze this chart screenshot." },
          { type:"input_image", image_url:`data:${mime};base64,${base64}` }
        ]
      }]
    };

    const r = await fetch("https://api.openai.com/v1/responses", {
      method:"POST",
      headers:{
        "Authorization":`Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type":"application/json"
      },
      body:JSON.stringify(body)
    });

    const data = await r.json();
    if (!r.ok) return res.status(r.status).json({error:data?.error?.message || "AI request failed."});

    const text = data.output_text || "";
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error("AI returned an unreadable response.");
      parsed = JSON.parse(match[0]);
    }

    parsed.confidence = Math.max(0, Math.min(100, Number(parsed.confidence) || 0));
    res.json(parsed);
  } catch (e) {
    res.status(500).json({error:e.message || "Unexpected server error."});
  }
});

app.get("/health",(req,res)=>res.json({ok:true}));

const port=Number(process.env.PORT||3000);
app.listen(port,()=>console.log(`Chart Signal AI running on http://localhost:${port}`));
