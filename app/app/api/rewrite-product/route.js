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
    price: { type: Type.STRING },
    availableFacts: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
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
  required: ["productTitle", "price", "availableFacts", "questions"],
};

const rewriteSchema = {
  type: Type.OBJECT,
  properties: {
    productTitle: { type: Type.STRING },
    productUrl: { type: Type.STRING },
    priceTierUsed: { type: Type.STRING },
    specsToInclude: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    selfCheckPassed: { type: Type.BOOLEAN },
    buyerObjections: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    rewrittenDescription: { type: Type.STRING },
    flags: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    suggestedAltText: { type: Type.STRING },
  },
  required: [
    "productTitle",
    "productUrl",
    "priceTierUsed",
    "specsToInclude",
    "selfCheckPassed",
    "buyerObjections",
    "rewrittenDescription",
    "flags",
    "suggestedAltText",
  ],
};

async function runGemini(ai, prompt, schema) {
  const models = [
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.5-flash-lite",
  ];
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

    const bodyText = productData?.body_html
      ? cheerio.load(productData.body_html).text().replace(/\s+/g, " ").trim()
      : "";
    const liveMainText = $("main").text().replace(/\s+/g, " ").trim().slice(0, 4500);
    const refundText =
      refundRes.status === "fulfilled"
        ? cheerio.load(refundRes.value).text().replace(/\s+/g, " ").trim().slice(0, 600)
        : "Not found";

    let priceTier = "$30–$150";
    let tierChecklist = `
PRICE TIER: $30–$150 (Ask ONLY for missing items from these 9):
1. Specific number or concrete outcome for the headline
2. Material / construction
3. Dimensions and weight
4. Capacity (exact count)
5. What's in the box
6. Care / maintenance
7. Best-for scenarios (specific moments)
8. One mechanical or material differentiator vs. the obvious alternative
9. One real customer quote mentioning a SPECIFIC detail of this product (plus guarantee if not in refund policy)`;

    if (numericPrice > 0 && numericPrice < 30) {
      priceTier = "Under $30";
      tierChecklist = `
PRICE TIER: Under $30 (STRICTLY ask ONLY for missing items from these 4 — DO NOT ask for dimensions, weight, care, best-for, or customer quote):
1. Specific number or concrete outcome for the headline
2. Material (what it's made of)
3. What's in the box
4. One differentiator vs. the obvious alternative`;
    } else if (numericPrice >= 150) {
      priceTier = numericPrice >= 1000 ? "$1,000+" : "$150–$1,000";
      tierChecklist = `
PRICE TIER: ${priceTier} (Ask ONLY for missing items from these 11):
1. Specific number or concrete outcome for the headline
2. Material / construction
3. Dimensions and weight
4. Capacity (exact count)
5. What's in the box
6. Care / maintenance
7. Best-for scenarios (specific moments)
8. One mechanical or material differentiator vs. the obvious alternative
9. One real customer quote mentioning a SPECIFIC detail of this product
10. Material story (origin, craft, or testing)
11. Scarcity or limited availability (if applicable)`;
    }

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

    if (action === "inspect") {
      const inspectPrompt = `
You are a Shopify product description writer. Follow STEPS 1, 2, and 3 in order. Do NOT guess, assume, or hallucinate any fact.

STEP 1: Extract available facts
From the scraped data below, extract every verifiable fact into availableFacts (name, price, dimensions, weight, material, capacity, battery, box contents, care, certifications, guarantee, reviews, numbers, limitations).

STEP 2 & 3: Identify gaps based on Price Tier
${tierChecklist}

For each missing item in the tier checklist above, add a question to "questions" (with key, label, placeholder, and defaultValue: "").
If an item is ALREADY clearly answered in the scraped data, omit it from questions or pre-fill defaultValue.
NEVER ask questions outside the tier checklist above.

SCRAPED PRODUCT DATA:
- Title: ${title}
- Price: ${price} (${priceTier})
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

    // action === "generate" -> STEP 4 & STEP 5
    const formattedAnswers = Object.entries(userAnswers)
      .map(([k, v]) => `- ${k}: ${v || "Not provided"}`)
      .join("\n");

    const generatePrompt = `
You are a Shopify product description writer. Execute STEP 4 and STEP 5 using ONLY the verified scraped facts and the user's answers below. Do NOT guess or invent any fact.

PRICE TIER RULES (${price}, tier: ${priceTier}):
- Under $30 (commodity): Headline + specs bullet list + 1 differentiator + guarantee (if found). Skip imagine line, best-for, mini-story, and quote.
- $30–$150: Full 7-section structure below.
- $150–$1,000: Full 7-section structure + material story + scarcity (if applicable).
- $1,000+: Spec table + standards/compliance + efficiency differentiator + technical quote. No imagine lines, no sensory words, no "best for weekend golf."

7-SECTION STRUCTURE (for $30–$1,000 tier):
1. Headline — One sentence. Must contain a specific number or concrete outcome. No "Immerse yourself," "Experience the full effects," "Elevate your," or any mood-only phrase. No guarantee in the headline.
2. Imagine / moment — One or two sentences. Name 2 to 3 SPECIFIC sounds, feelings, or scenes. No abstract words ("calm," "peaceful," "premium") without a concrete noun attached. For pro/B2B products, skip this section entirely.
3. Specs — Bullet list (- ). Include EVERY spec fact from the scraped data and user's answers. Every bullet must be a verifiable fact (number, material, dimension, count). No "several," "multiple," "various." Use numbers.
4. Best for — One line. 2 to 3 specific scenarios (a moment or location, not a reworded benefit).
5. Differentiator — One or two lines. "Unlike [obvious alternative], this [mechanical/material reason]." Must be a HOW, not a WHAT. No "designed specifically to enhance your experience."
6. Customer quote — One quote + name mentioning a specific detail of THIS product. If not provided, write [QUOTE NEEDED].
7. Guarantee — One line. Exact days, exact terms.

HARD RULES:
- Total length: 100–200 words (consumer) or 150–300 words (premium), with blank lines between sections.
- Do NOT include: price, image alt text, internal notes, brand history, "we're proud to," "high quality," "premium," "luxury," "best in class," "top-notch," ** markdown stars, or em dashes.
- No "TBD" in the final output. If a required fact is still missing, flag it as [CONFIRM: fact needed].
- Write in the customer's language, not the brand's language.

MANDATORY SELF-CHECK BEFORE OUTPUTTING rewrittenDescription:
1. First list EVERY spec fact from the scraped data and the user's answers into specsToInclude.
2. Did I include EVERY one of those specs in the bullet list of rewrittenDescription? If not, add it.
3. Did I include any banned content (price, alt text, internal notes, "TBD", **, em dashes)? If yes, delete it.
4. Does any bullet restate the headline word-for-word or say something obviously true (like "1 pair included" unless it's a pack count)? If yes, replace it with a real spec.
5. Are any units redundant (for example, "32 dB NRR" -> write "32 dB noise reduction" or "NRR 32", never "dB NRR" together)? Fix them.
6. Did I drop any fact the user provided? If yes, add it back.
7. Set selfCheckPassed to true ONLY after all 6 checks pass, then output rewrittenDescription.

STEP 5: FLAG (populate the "flags" array)
List any [CONFIRM:] or [QUOTE NEEDED] tags, unverified claims from the original page, or technically inaccurate lines.
Also set priceTierUsed to "${priceTier}" and buyerObjections (top 3 remaining buyer hesitations).

SCRAPED PRODUCT DATA:
- Title: ${title}
- Price: ${price}
- URL: ${cleanProductUrl}
- Shopify Description: "${bodyText || "(Empty)"}"
- Live Page Text: "${liveMainText.slice(0, 2500)}"
- Refund Policy: "${refundText}"

USER-PROVIDED ANSWERS:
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