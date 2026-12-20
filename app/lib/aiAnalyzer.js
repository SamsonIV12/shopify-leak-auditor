import { GoogleGenAI, Type } from "@google/genai";

const FALLBACK_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
];

const croAuditSchema = {
  type: Type.OBJECT,
  properties: {
    executiveSummary: { type: Type.STRING },
    predictedDailyTickets: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    croOpportunities: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          opportunityHeadline: { type: Type.STRING },
          opportunityText: { type: Type.STRING },
          whyItMattersHeadline: { type: Type.STRING },
          whyItMattersText: { type: Type.STRING },
          desktopCopy: {
            type: Type.OBJECT,
            properties: {
              superHeadline: { type: Type.STRING },
              headline: { type: Type.STRING },
              supportingCopy: { type: Type.STRING },
              primaryCta: { type: Type.STRING },
              secondaryCta: { type: Type.STRING },
            },
            required: [
              "superHeadline",
              "headline",
              "supportingCopy",
              "primaryCta",
              "secondaryCta",
            ],
          },
          mobileCopy: {
            type: Type.OBJECT,
            properties: {
              headline: { type: Type.STRING },
              supportingCopy: { type: Type.STRING },
            },
            required: ["headline", "supportingCopy"],
          },
          visualBuildNotes: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: [
          "opportunityHeadline",
          "opportunityText",
          "whyItMattersHeadline",
          "whyItMattersText",
          "desktopCopy",
          "mobileCopy",
          "visualBuildNotes",
        ],
      },
    },
    verificationNote: { type: Type.STRING },
    productRewrite: {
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
    },
  },
  required: [
    "executiveSummary",
    "predictedDailyTickets",
    "croOpportunities",
    "verificationNote",
    "productRewrite",
  ],
};

export async function generateAiAuditInsights(scan, scoredAudit) {
  const weakestProduct = scan.catalog.flaggedProducts[0] || null;

  if (!process.env.GEMINI_API_KEY) {
    return {
      available: false,
      reason: "GEMINI_API_KEY is not configured in .env.local.",
    };
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

  const realProductsList = (scan.catalog.sampleProducts || [])
    .map(
      (p, idx) =>
        `${idx + 1}. "${p.title}" (Price: ${p.price || "Not listed"}) -> "${p.description || "No description in body_html"}"`
    )
    .join("\n");

  const prompt = `
You are a senior Shopify Conversion Rate Optimization (CRO) Consultant.
Analyze this real Shopify store scan and produce a clean, executive-ready CRO audit report.

RULES & TONE:
1. STRICT GROUNDING RULE: ONLY reference real product names, prices, and return/shipping terms provided in the input data. Never invent products or assume a 30-day return window if the store's policy says otherwise. If a detail is not in the data below, do not guess it.
2. Never promise specific percentage conversion gains (do not say "boost sales by 30%"). Frame everything around removing buyer hesitation and making the buying process clear.
3. Write in plain, direct, human English. Avoid marketing buzzwords, fluff, or robotic filler.
4. NEVER use em dashes or en dashes anywhere in your output. Use commas or periods instead.
5. For croOpportunities, provide the TOP 2 major conversion leaks found on this store, using the actual product names, prices, and policy facts below.
6. Every opportunity must include ready-to-paste Desktop and Mobile copy, plus 3 numbered visual build/placement notes.
7. End with a clear verificationNote stating that all product, shipping, and policy claims must be verified by the store owner before publishing.

REAL SCRAPED STORE DATA:
- Store URL: ${scan.storeUrl}
- Overall Leak Score: ${scoredAudit.overallScore}/100
- Total Products Scanned: ${scan.catalog.productCount}
- Average Description Word Count: ${scan.catalog.avgWordCount}
- Thin Descriptions (<50 words): ${scan.catalog.thinDescriptions}
- Missing Sizing/Dimensions: ${scan.catalog.missingSizingOrSpecs}
- Missing Materials/Care: ${scan.catalog.missingMaterialsOrCare}
- Support Stack Detected: ${
    scan.supportStack.helpdesks.length > 0
      ? scan.supportStack.helpdesks.join(", ")
      : "None detected"
  }
- Self-Serve Tracking/Returns: ${
    scan.supportStack.selfServeTools.length > 0
      ? scan.supportStack.selfServeTools.join(", ")
      : "None detected"
  }

REAL SHIPPING POLICY EXCERPT:
"${scan.policies.shipping.exists ? scan.policies.shipping.excerpt : "No shipping policy page found."}"

REAL REFUND/RETURN POLICY EXCERPT:
"${scan.policies.refund.exists ? scan.policies.refund.excerpt : "No refund policy page found."}"

REAL SAMPLE PRODUCTS FROM CATALOG:
${realProductsList || "No products found."}

WEAKEST PRODUCT TO REWRITE:
${
  weakestProduct
    ? `Title: ${weakestProduct.title}
Price: ${weakestProduct.price || "Not listed"}
URL: ${weakestProduct.url}
Current Description: "${weakestProduct.descriptionText.slice(0, 800) || "(Empty)"}"
Detected Issues: ${weakestProduct.issues.join(", ")}`
    : "No product catalog found via /products.json."
}

Also include:
- executiveSummary: 2 to 3 direct sentences explaining the biggest revenue and daily support leaks on this specific store.
- predictedDailyTickets: 3 specific repetitive emails this store likely receives daily based on the real policies and products above.
- productRewrite: rewrite for the weakest product above using ONLY facts from its real description/policies (do NOT invent materials, return windows, or [Insert X] brackets; add a short 'Note for Store Owner: Confirm exact specs' line at the end if measurements are missing).
`;

  for (const modelName of FALLBACK_MODELS) {
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: croAuditSchema,
          },
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("AI timeout")), 20000)
        ),
      ]);

      const parsed = JSON.parse(response.text);

      return {
        available: true,
        modelUsed: modelName,
        ...parsed,
      };
    } catch (err) {
      console.warn(
        `Model ${modelName} failed (${err?.message || "error"}), trying fallback...`
      );
    }
  }

  return {
    available: false,
    reason: "All AI models are currently busy—technical audit completed normally.",
  };
}