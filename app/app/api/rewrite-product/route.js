import { NextResponse } from "next/server";
import * as cheerio from "cheerio";
import { GoogleGenAI, Type } from "@google/genai";

export const maxDuration = 60;

const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

const productAuditSchema = {
  type: Type.OBJECT,
  properties: {
    productTitle: { type: Type.STRING },
    productUrl: { type: Type.STRING },
    price: { type: Type.STRING },
    factsFound: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    missingFactsNeeded: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    flaggedClaims: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    sectionAudit: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          section: { type: Type.STRING },
          status: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
        required: ["section", "status", "reason"],
      },
    },
  },
  required: [
    "productTitle",
    "productUrl",
    "price",
    "factsFound",
    "missingFactsNeeded",
    "flaggedClaims",
    "sectionAudit",
  ],
};

async function runGemini(ai, prompt) {
  const models = [
    "gemini-helium",
    "gemini-4-hydrogen"
  ];
  for (const modelName of models) {
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: productAuditSchema,
          },
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("AI timeout")), 20000)
        ),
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
    const { productUrl } = await req.json();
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

    const [htmlRes, jsonRes, refundRes] = await Promise.allSettled([
      fetch(cleanProductUrl, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(6000) }).then((r) => r.text()),
      fetch(`${cleanProductUrl}.json`, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(6000) }).then((r) => r.json()),
      fetch(`${parsedUrl.origin}/policies/refund-policy`, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(6000) }).then((r) => r.text()),
    ]);

    const productData = jsonRes.status === "fulfilled" ? jsonRes.value?.product : null;
    const html = htmlRes.status === "fulfilled" ? htmlRes.value : "";
    const $ = cheerio.load(html || "");
    $("script, style, noscript").remove();

    const title = productData?.title || $("h1").first().text().trim() || "Selected Product";
    const price = productData?.variants?.[0]?.price
      ? `$${productData.variants[0].price}`
      : "Not listed";
    const bodyText = productData?.body_html
      ? cheerio.load(productData.body_html).text().replace(/\s+/g, " ").trim()
      : "";
    const liveMainText = $("main").text().replace(/\s+/g, " ").trim().slice(0, 4500);
    const refundText =
      refundRes.status === "fulfilled"
        ? cheerio.load(refundRes.value).text().replace(/\s+/g, " ").trim().slice(0, 600)
        : "Not found";

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

    const auditPrompt = `
I am auditing a Shopify product page. Read the copy and data below and output a strict, factual audit.
Do NOT write a description. Do NOT suggest a rewrite. Just audit. NEVER use em dashes.
You are reading the raw source of the page, not the rendered view. Do NOT flag JavaScript, CSS, HTML structure, or source-level formatting as issues. Only flag what a VISITOR would actually see and read on the page.

1. factsFound: List ONLY facts relevant to the product description (specs, materials, dimensions, claims, reviews, guarantee). Do NOT list shipping times, stock status, or processing times.

2. missingFactsNeeded: List ONLY facts needed to WRITE the product description (such as material, dimensions, weight, capacity, box contents, care, differentiator, customer quote, guarantee). Do NOT list operational details like shipping times, contact info, or stock status.

3. flaggedClaims: Flag any claim on the page that is unprovable, redundant, or technically inaccurate.
CRITICAL RULE FOR flaggedClaims: Only flag as "LIABILITY RISK: [exact quote and explanation]" claims that promise a specific medical or therapeutic OUTCOME (e.g., "eliminates pain", "cures", "regenerates tissue", "reduces inflammation"). Do NOT flag use-case descriptions (e.g., "use during therapy", "accompany your session", "for post-workout recovery") as liability risks—those are context, not outcome promises. Medical outcome liability risks take priority over all other flags.

4. sectionAudit: Evaluate ALL 7 sections below. For each, set status to "MISSING", "WEAK", or "STRONG", and explain why in 1 direct sentence:
   - Headline (has a number or concrete outcome?)
   - Imagine/moment (names specific scenes, not abstract feelings?)
   - Specs (real facts, not restating the headline?)
   - Best-for (specific scenarios, not reworded benefit?)
   - Differentiator (mechanical HOW, not "designed to enhance"?)
   - Customer quote (mentions a specific detail of THIS product?)
   - Guarantee (exact days, clean formatting?)
CONSISTENCY RULE FOR sectionAudit: Do NOT mark a section as STRONG if the same fact or claim is flagged in flaggedClaims. If a headline number or claim is flagged as unprovable or a liability risk, the Headline MUST be marked WEAK, not STRONG.

PRODUCT DATA:
- Title: ${title}
- Price: ${price}
- URL: ${cleanProductUrl}
- Shopify Description: "${bodyText || "(Empty)"}"
- Live Page Text: "${liveMainText}"
- Refund Policy: "${refundText}"
`;

    const auditResult = await runGemini(ai, auditPrompt);
    return NextResponse.json({ productAudit: auditResult });
  } catch (err) {
    return NextResponse.json(
      { error: err?.message || "Failed to audit this product." },
      { status: 500 }
    );
  }
}