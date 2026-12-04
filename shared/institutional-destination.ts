import { z } from "zod";
import { validateEntityName, validatePersonName } from "./banking-validation";

import { DESTINATION_COUNTRIES, destinationCountryName } from "./countries";

export { DESTINATION_COUNTRIES, destinationCountryName };

const field = (label: string, max: number) => z.string()
  .trim().min(1, `${label} is required`).max(max, `${label} must be ${max} characters or fewer`)
  .refine(value => !/[\u0000-\u001f\u007f]/.test(value), `${label} contains invalid characters`);

export const institutionalDestinationSchema = z.object({
  institutionName: field("Institution name", 200)
    .refine(v => validateEntityName(v, "Receiving financial institution").valid, "Enter a valid financial institution name"),
  institutionAccountNumber: field("Receiving account or portfolio ID", 100)
    .refine(v => /^[A-Za-z0-9][A-Za-z0-9\s-]{3,49}$/.test(v) && /[0-9]/.test(v), "Receiving account or portfolio ID must contain 4–50 alphanumeric characters including digits"),
  institutionCountry: z.string().refine(code => DESTINATION_COUNTRIES.includes(code), "Select a destination country"),
  destinationDetails: z.string().trim().max(1000, "Destination details must be 1000 characters or fewer")
    .refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), "Destination details contain invalid characters")
    .optional().default(""),
  accountHolderType: z.enum(["own", "other"]).default("own"),
  accountHolderName: field("Account holder name", 200).nullable().optional(),
}).superRefine((data, ctx) => {
  if (data.accountHolderType === "other") {
    if (!data.accountHolderName) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["accountHolderName"], message: "Account holder name is required" });
    } else {
      const holderCheck = validatePersonName(data.accountHolderName, { label: "Account holder name" });
      if (!holderCheck.valid) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["accountHolderName"], message: holderCheck.message });
      }
    }
  }
});
