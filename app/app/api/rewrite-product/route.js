import { NextResponse } from "next/server";
import * as cheerio from "cheerio";
import { GoogleGenAI, Type } from "@google/genai";

export const maxDuration = 60;

const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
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

export async function POST(req) {
  try {
    const { productUrl } = await req.json();
    if (!productUrl) {
      return NextResponse.json({ error: "Product URL is required." }, { status: 400 });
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
    const shippingText =
      shipRes.status === "fulfilled"
        ? cheerio.load(shipRes.value).text().replace(/\s+/g, " ").trim().slice(0, 500)
        : "Not found";
    const refundText =
      refundRes.status === "fulfilled"
        ? cheerio.load(refundRes.value).text().replace(/\s+/g, " ").trim().slice(0, 500)
        : "Not found";

    if (!process.env.GEMINI_API_KEY) {
      return NextResponse.json({ error: "GEMINI_API_KEY not configured." }, { status: 500 });
    }

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const prompt = `
Write a Shopify product description for the product below using ONLY the real scraped data provided. Never invent numbers, materials, or reviews that are not in the data.

FOLLOW THESE 10 RULES STRICTLY:
1. First line = headline with a specific number or concrete outcome from the data. No "Immerse yourself," "Experience the full effects," or mood-only phrases.
2. Second section = one "Imagine…" sentence naming 2 to 3 specific sounds, physical feelings, or scenes the customer will experience. No abstract words like "calm" or "peaceful" without a concrete noun attached.
3. Specs as a bullet list (- ). Every bullet must be a verifiable fact (number, material, dimension, count, care) from the data below. No restating the headline. If zero verifiable specs exist in the data, write "- Specs not listed on page (add material, dimensions, and box contents)".
4. One line: "Best for [specific scenario 1], [scenario 2], or [scenario 3]."
5. One line: "Unlike [obvious competitor/alternative], [concrete reason this is different based on the data]."
6. One customer quote + name if a real quote appears in the scraped text below; otherwise write "Customer review: TBD".
7. Guarantee line at the end using the exact real refund/guarantee terms below (if none found, omit).
8. Total length: 100 to 200 words with blank lines between sections.
9. Do NOT include: price, image alt text, brand history, "we're proud to," "high quality," "premium," ** markdown stars, em dashes, or any claim you cannot prove from the data.
10. Write in the target customer's everyday language.

Also populate buyerObjections with the 3 most important missing specs or proof gaps found in the data.

SCRAPED PRODUCT & POLICY DATA:
- Product: ${title}
- URL: ${cleanProductUrl}
- Shopify Description: "${bodyText || "(Empty)"}"
- Live Page Text: "${liveMainText}"
- Shipping Policy: "${shippingText}"
- Refund Policy: "${refundText}"
`;

    const models = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
    for (const modelName of models) {
      try {
        const response = await Promise.race([
          ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: {
              responseMimeType: "application/json",
              responseSchema: rewriteSchema,
            },
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("AI timeout")), 7000)),
        ]);

        const parsed = JSON.parse(response.text);
        return NextResponse.json({ productRewrite: parsed });
      } catch {
        // try next model
      }
    }

    return NextResponse.json(
      { error: "AI models are currently busy. Please try again in a moment." },
      { status: 503 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err?.message || "Failed to rewrite this product." },
      { status: 500 }
    );
  }
}