import { NextResponse } from "next/server";
import * as cheerio from "cheerio";
import { GoogleGenAI, Type } from "@google/genai";

export const maxDuration = 60;

const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

const inspectSchema = {
  type: Type.OBJECT,
  properties: {
    productTitle: { type: Type.STRING },
    foundSummary: { type: Type.STRING },
    questions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          key: { type: Type.STRING },
          label: { type: Type.STRING },
          placeholder: { type: Type.STRING },
          defaultValue: { type: Type.STRING },
        },
        required: ["key", "label", "placeholder", "defaultValue"],
      },
    },
  },
  required: ["productTitle", "foundSummary", "questions"],
};

const rewriteSchema = {
  type: Type.OBJECT,
  properties: {
    productTitle: { type: Type.STRING },
    productUrl: { type: Type.STRING },
    buyerObjections: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    rewrittenDescription: { type: Type.STRING },
    suggestedAltText: { type: Type.STRING },
  },
  required: [
    "productTitle",
    "productUrl",
    "buyerObjections",
    "rewrittenDescription",
    "suggestedAltText",
  ],
};

async function runGemini(ai, prompt, schema) {
  const models = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
  for (const modelName of models) {
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: schema,
          },
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("AI timeout")), 7000)),
      ]);
      return JSON.parse(response.text);
    } catch {
      // try next model
    }
  }
  throw new Error("AI models are currently busy. Please try again in a moment.");
}

export async function POST(req) {
  try {
    const { productUrl, action = "inspect", userAnswers = {} } = await req.json();
    if (!productUrl) {
      return NextResponse.json({ error: "Product URL is required." }, { status: 400 });
    }

    if (!process.env.GEMINI_API_KEY) {
      return NextResponse.json({ error: "GEMINI_API_KEY not configured." }, { status: 500 });
    }

    let cleaned = productUrl.trim();
    if (!/^https?:\/\//i.test(cleaned)) cleaned = "https://" + cleaned;
    const parsedUrl = new URL(cleaned);
    const cleanProductUrl = `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/$/, "")}`;

    const [htmlRes, jsonRes, shipRes, refundRes] = await Promise.allSettled([
      fetch(cleanProductUrl, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(4000) }).then((r) => r.text()),
      fetch(`${cleanProductUrl}.json`, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(4000) }).then((r) => r.json()),
      fetch(`${parsedUrl.origin}/policies/shipping-policy`, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(3500) }).then((r) => r.text()),
      fetch(`${parsedUrl.origin}/policies/refund-policy`, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(3500) }).then((r) => r.text()),
    ]);

    const productData = jsonRes.status === "fulfilled" ? jsonRes.value?.product : null;
    const html = htmlRes.status === "fulfilled" ? htmlRes.value : "";
    const $ = cheerio.load(html || "");
    $("script, style, noscript").remove();

    const title = productData?.title || $("h1").first().text().trim() || "Selected Product";
    const bodyText = productData?.body_html
      ? cheerio.load(productData.body_html).text().replace(/\s+/g, " ").trim()
      : "";
    const liveMainText = $("main").text().replace(/\s+/g, " ").trim().slice(0, 4500);
    const refundText =
      refundRes.status === "fulfilled"
        ? cheerio.load(refundRes.value).text().replace(/\s+/g, " ").trim().slice(0, 500)
        : "Not found";

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

    if (action === "inspect") {
      const inspectPrompt = `
You are preparing to write a 10-rule Shopify product description for "${title}".
Look at the scraped product data and refund policy below.

1. Summarize in 1 short sentence what you already found on the page (foundSummary).
2. Return 5 questions to collect everything needed for a complete copy:
   - key: "keySpecs", label: "Key specs (material, size, weight, battery, what's in the box, care)"
   - key: "mainBenefit", label: "Main benefit (#1 problem solved, in one sentence)"
   - key: "targetCustomer", label: "Target customer (who buys this and why)"
   - key: "differentiator", label: "Differentiator (how it beats the obvious alternative)"
   - key: "customerQuote", label: "Customer quote + name (paste 1 real review from their page)"
   - key: "guarantee", label: "Guarantee (e.g. 90-day money-back guarantee)"

For each question, if the answer is ALREADY clearly present in the scraped data below, put it in defaultValue! If it is missing from the scraped data, leave defaultValue as "".

SCRAPED DATA:
- Title: ${title}
- Shopify Description: "${bodyText || "(Empty)"}"
- Live Page Text: "${liveMainText}"
- Refund Policy: "${refundText}"
`;
      const inspected = await runGemini(ai, inspectPrompt, inspectSchema);
      return NextResponse.json({
        mode: "inspect",
        productUrl: cleanProductUrl,
        ...inspected,
      });
    }

    // action === "generate"
    const formattedAnswers = Object.entries(userAnswers)
      .map(([k, v]) => `- ${k}: ${v || "Not provided"}`)
      .join("\n");

    const generatePrompt = `
Write a Shopify product description for "${title}" using the scraped data AND the user-provided details below.

FOLLOW THESE 10 RULES STRICTLY:
1. First line = headline with a specific number or concrete outcome. No "Immerse yourself," "Experience the full effects," or mood-only phrases.
2. Second section = one "Imagine…" sentence naming 2 to 3 specific sounds, physical feelings, or scenes the customer will experience. No abstract words like "calm" or "peaceful" without a concrete noun attached.
3. Specs as a bullet list (- ). Every bullet must be a verifiable fact (number, material, dimension, count, care). No restating the headline.
4. One line: "Best for [specific scenario 1], [scenario 2], or [scenario 3]."
5. One line: "Unlike [obvious competitor/alternative], [concrete reason this is different]."
6. One customer quote + name.
7. Guarantee line at the end.
8. Total length: 100 to 200 words with blank lines between sections.
9. Do NOT include: price, image alt text, internal notes, brand history, "we're proud to," "high quality," "premium," ** markdown stars, em dashes, or any claim you cannot prove.
10. Write in the target customer's everyday language.

SCRAPED DATA:
- Product: ${title}
- URL: ${cleanProductUrl}
- Shopify Description: "${bodyText || "(Empty)"}"
- Live Page Text: "${liveMainText.slice(0, 2000)}"
- Refund Policy: "${refundText}"

USER-PROVIDED DETAILS (USE THESE DIRECTLY):
${formattedAnswers}
`;

    const generated = await runGemini(ai, generatePrompt, rewriteSchema);
    return NextResponse.json({
      mode: "generate",
      productRewrite: generated,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err?.message || "Failed to process product rewrite." },
      { status: 500 }
    );
  }
}