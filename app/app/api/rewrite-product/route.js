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
You are a senior Shopify CRO Copywriter. Rewrite this exact product page so the description is 100% customer-facing and ready to publish.

STRICT RULES:
1. GROUNDING: ONLY reference real product details, specs, differentiators, and reviews found in the data below. NEVER invent measurements, materials, dB ratings, battery hours, certifications, or fake quotes.
2. WHAT TO EXCLUDE FROM rewrittenDescription:
   - NEVER include the product price.
   - NEVER include internal notes like "Note for Store Owner", TODOs, [Insert X] brackets, or image alt text inside rewrittenDescription.
   - NEVER use ** markdown asterisks, em dashes, or en dashes.
   - NEVER repeat the headline or vague benefits inside the spec bullets (e.g. do NOT write "- Combines heat therapy"). Bullets must ONLY contain concrete specs (materials, dimensions, weight, levels, battery, box contents, care) found in the data. If no concrete specs exist in the data, omit the bullet list completely.
3. WHAT TO INCLUDE IN buyerObjections:
   - List the 3 biggest missing physical specs or proof gaps (e.g. missing weight/battery/material/care or review proof) so the store owner knows what needs to be added.

REQUIRED STRUCTURE FOR rewrittenDescription (150 to 250 words, white space between sections):
1. Headline (first line, plain text, no asterisks): A concrete, specific benefit based on real product data.
2. Opening line: State the #1 problem solved or benefit. Never start with "Introducing..." or "We're proud to...".
3. "Imagine" moment + sensory detail: One short paragraph starting with "Imagine..." using 1 to 2 vivid sensory words tied to the product.
4. Specs / What's in the box: Bullet list (- ) of concrete physical specs ONLY from the data below.
5. Best-for scenarios: 1 to 2 lines naming exact everyday moments this product fits.
6. Differentiator & Social proof: Include ONLY if real proof, differentiator, or a verified customer quote exists in the data below. Otherwise omit cleanly.

PRODUCT DATA:
- Title: ${title}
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