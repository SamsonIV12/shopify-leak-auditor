import { GoogleGenAI, Type } from "@google/genai";

const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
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

  const prompt = `
You are a senior Shopify Conversion Rate Optimization (CRO) Consultant.
Analyze this raw Shopify store scan and produce a clean, executive-ready CRO audit report.

RULES & TONE:
1. Never promise specific percentage conversion gains (do not say "boost sales by 30%"). Frame everything around removing buyer hesitation and making the buying process clear.
2. Write in plain, direct, human English. Avoid marketing buzzwords, fluff, or robotic filler.
3. NEVER use em dashes or en dashes anywhere in your output. Use commas or periods instead.
4. For croOpportunities, provide the TOP 2 major conversion leaks found on this store.
5. Every opportunity must include ready-to-paste Desktop and Mobile copy, plus 3 numbered visual build/placement notes.
6. End with a clear verificationNote stating that all product, shipping, and policy claims must be verified by the store owner before publishing.

STORE DATA:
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
      : "None (likely manual email)"
  }
- Self-Serve Tracking/Returns: ${
    scan.supportStack.selfServeTools.length > 0
      ? scan.supportStack.selfServeTools.join(", ")
      : "None detected"
  }
- Shipping Policy Exists: ${scan.policies.shipping.exists} (Clear timeline: ${
    scan.policies.shipping.hasClearTimeline
  })
- Refund Policy Exists: ${scan.policies.refund.exists} (Clear timeline: ${
    scan.policies.refund.hasClearTimeline
  })

WEAKEST PRODUCT TO REWRITE:
${
  weakestProduct
    ? `Title: ${weakestProduct.title}
URL: ${weakestProduct.url}
Current Description: "${weakestProduct.descriptionText.slice(0, 800) || "(Empty)"}"
Detected Issues: ${weakestProduct.issues.join(", ")}`
    : "No product catalog found via /products.json."
}

Also include:
- executiveSummary: 2 to 3 direct sentences explaining the biggest revenue and daily support leaks.
- predictedDailyTickets: 3 specific repetitive emails this store likely receives daily and why.
- productRewrite: rewrite for the weakest product above (do NOT use [Insert X] brackets inside the description; add a short 'Note for Store Owner: Confirm exact specs' line at the end if measurements are missing).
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
          setTimeout(() => reject(new Error("AI timeout")), 7000)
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