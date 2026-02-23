import { z } from "zod";

export const GuideCreateSchema = z.object({
  category: z.string().trim().min(1).optional().nullable(),
  subcategory: z.string().trim().min(1).optional().nullable(),
  title: z.string().min(3),
  slug: z.string().min(3),
  product: z.string().optional(),
  summary: z.string().optional()
});

export const StepCreateSchema = z.object({
  stepOrder: z.number().int().min(1),
  title: z.string().min(3),
  description: z.string().optional(),
  gifUrl: z.string().optional()
});
