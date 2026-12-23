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
    isBlankPage: { type: Type.BOOLEAN },
    blankPageMessage: { type: Type.STRING },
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
    selfCheckPassed: { type: Type.BOOLEAN },
  },
  required: [
    "productTitle",
    "productUrl",
    "price",
    "isBlankPage",
    "blankPageMessage",
    "factsFound",
    "missingFactsNeeded",
    "flaggedClaims",
    "sectionAudit",
    "selfCheckPassed",
  ],
};

async function runGemini(ai, prompt) {
  const models = [
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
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
          setTimeout(() => reject(new Error("AI timeout")), 10000)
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
    const rawPrice = productData?.variants?.[0]?.price || "";
    const numericPrice = parseFloat(rawPrice) || 0;
    const price = rawPrice ? `$${rawPrice}` : "Not listed";
    const maxMissing = numericPrice > 0 && numericPrice < 30 ? 3 : 5;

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
Audit this Shopify product page. Do NOT write or rewrite the copy. NEVER use em dashes.
You are reading the raw source of the page, not the rendered view. Do NOT flag JavaScript, CSS, HTML structure, or source-level formatting. Only flag what a VISITOR would actually see and read.

STEP 0: Page State Check
First, determine: does this page have a product description with 3+ sentences of actual copy (not just a title, price, and guarantee)?
- If NO (page is essentially empty: title + price + guarantee only):
  Set isBlankPage to true, set blankPageMessage to:
  "BLANK PAGE. Ask client for (max 3):
  1. [the specific number/fact needed for the headline]
  2. [material or construction]
  3. [the one differentiator vs. the obvious alternative]"
  Leave factsFound, missingFactsNeeded, flaggedClaims, and sectionAudit as empty arrays [], set selfCheckPassed to true, and STOP.
- If YES:
  Set isBlankPage to false, blankPageMessage to "", and continue to Steps 1-4:

STEP 4 FIRST (Flagged Claims -> populate flaggedClaims):
Flag ONLY these 4 specific claim types. Do NOT flag anything else:
- MEDICAL OUTCOME PROMISES: "eliminates pain," "cures," "regenerates tissue," "reduces inflammation," "treats [condition]," "heals"
- NUMBERS WITHOUT A SOURCE: "100,000+ customers," "#1 brand," "best in class" (no citation or test)
- CONTRADICTORY SPECS: same attribute listed with two different values on the page
- TECHNICALLY INACCURATE: a claim that is factually wrong about how the product works (e.g., "shuts off your vision senses")
Do NOT flag: use-case descriptions ("use during therapy," "accompany your session"), marketing adjectives ("premium," "comfortable," "ultra soft"), grammar or formatting issues, the word "risk free" in a guarantee context, or JS/HTML/CSS.

STEP 1 (7-Section Check -> populate sectionAudit):
For each of the 7 sections, set status to "STRONG", "WEAK", or "MISSING", and give 1 sentence of justification:
1. Headline (has a specific number or concrete outcome?)
2. Imagine/moment (names 2+ specific scenes, sounds, or physical sensations?)
3. Specs (real verifiable facts? Any bullet restating the headline?)
4. Best-for (specific moments or locations, not a reworded benefit?)
5. Differentiator (mechanical HOW vs. an obvious alternative?)
6. Customer quote (mentions a specific detail of THIS product?)
7. Guarantee (exact duration, clean formatting?)
CONSISTENCY RULE: If a fact is flagged in flaggedClaims, the section containing it in sectionAudit MUST be marked WEAK, not STRONG. If a section is marked STRONG, do NOT flag the same fact in flaggedClaims.

STEP 2 (Facts Found on Page -> populate factsFound):
List every fact relevant to the product description (specs, materials, dimensions, claims, reviews, guarantee terms).
Do NOT list: shipping times, stock status, processing times, contact info, or any operational detail.

STEP 3 (Missing Facts -> populate missingFactsNeeded, MAX ${maxMissing} items):
List a maximum of ${maxMissing} missing facts the client needs to provide, prioritized in this exact order:
1. The specific number/fact needed for the headline
2. Material or construction
3. The differentiator (what makes it different from the obvious alternative)
4. One customer quote mentioning a specific detail
5. Guarantee terms (exact days, conditions)
Do NOT list more than ${maxMissing} items.

SELF-CHECK BEFORE OUTPUTTING:
Verify Step 0, the 4-type Flagged Claims filter, the MAX ${maxMissing} Missing Facts cap, Step 1 vs Step 4 consistency, zero shipping/stock/operational details in Facts Found, and zero rewritten copy. Set selfCheckPassed to true only after all checks pass.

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