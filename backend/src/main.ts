import { z } from "zod";
import express from "express";
import cors from "cors";
import path from "path";
import fs from "fs";
import multer from "multer";

import authRoutes from "./auth/auth.routes";
import { prisma } from "./prisma";
import { adminGuard } from "./adminGuard";
import { GuideCreateSchema, StepCreateSchema } from "./validators";

const app = express();

// 1) Middlewares
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

// Sadece /api altında UTF-8 JSON header
app.use((req, res, next) => {
  if (req.path.startsWith("/api")) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
  }
  next();
});

// 2) Routes (auth)
app.use("/api/auth", authRoutes);

// 3) Uploads static
const uploadDir = process.env.UPLOAD_DIR || "./uploads";
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

app.use("/uploads", express.static(path.resolve(uploadDir)));

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    cb(null, `${Date.now()}-${safe}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 20 * 1024 * 1024 } });

// 4) Health
app.get("/health", (_req, res) => res.json({ ok: true }));

/* =========================================================
   5) PUBLIC: Categories tree
   GET /api/categories
   returns: [{ id, name, children: [{id,name}] }]
========================================================= */

type CatDTO = { id: string; name: string; children: { id: string; name: string }[] };

app.get("/api/categories", async (_req, res) => {
  const cats = await prisma.category.findMany({
    where: { parentId: null },
    orderBy: { name: "asc" },
    include: { children: { orderBy: { name: "asc" } } },
  });

  const out: CatDTO[] = cats.map((c) => ({
    id: c.id,
    name: c.name,
    children: c.children.map((ch) => ({ id: ch.id, name: ch.name })),
  }));

  res.json(out);
});

/* =========================================================
   6) PUBLIC: Guides
========================================================= */

app.get("/api/guides", async (_req, res) => {
  const guides = await prisma.guide.findMany({
    orderBy: { updatedAt: "desc" },
    include: {
      category: { select: { id: true, name: true } },
      subcategory: { select: { id: true, name: true } },
    },
  });

  // Frontend'in kolay tüketmesi için flatten
  res.json(
    guides.map((g) => ({
      id: g.id,
      title: g.title,
      slug: g.slug,
      product: g.product,
      summary: g.summary,
      category: g.category ? { id: g.category.id, name: g.category.name } : null,
      subcategory: g.subcategory ? { id: g.subcategory.id, name: g.subcategory.name } : null,
      updatedAt: g.updatedAt,
    }))
  );
});

app.get("/api/guides/:slug", async (req, res) => {
  const { slug } = req.params;

  const guide = await prisma.guide.findUnique({
    where: { slug },
    include: {
      category: { select: { id: true, name: true } },
      subcategory: { select: { id: true, name: true } },
      steps: { orderBy: { stepOrder: "asc" } },
    },
  });

  if (!guide) return res.status(404).json({ error: "Not found" });

  res.json({
    ...guide,
    category: guide.category ? { id: guide.category.id, name: guide.category.name } : null,
    subcategory: guide.subcategory ? { id: guide.subcategory.id, name: guide.subcategory.name } : null,
  });
});

/* =========================================================
   7) ADMIN: Categories CRUD (basic add)
   - POST /api/admin/categories  { name, parentId? }
========================================================= */

const CategoryCreateSchema = z.object({
  name: z.string().trim().min(2),
  parentId: z.string().trim().min(1).optional().nullable(),
});

app.post("/api/admin/categories", adminGuard, async (req, res) => {
  const parsed = CategoryCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());

  const name = parsed.data.name.trim();
  const parentId = parsed.data.parentId ?? null;

  if (parentId) {
    const parent = await prisma.category.findUnique({ where: { id: parentId } });
    if (!parent) return res.status(400).json({ error: "parentId geçersiz" });
  }

  try {
    const created = await prisma.category.create({
      data: { name, parentId },
    });
    res.json(created);
  } catch (e: any) {
    // unique name
    return res.status(400).json({ error: e?.message || "Category create failed" });
  }
});

/* =========================================================
   8) ADMIN: Guides / Steps
========================================================= */

// Create guide (güncel şemada categoryId/subcategoryId göndereceğiz)
const CreateGuideSchema = z.object({
  title: z.string().min(3),
  slug: z.string().min(3).regex(/^[a-z0-9-]+$/i, "slug sadece harf/rakam/- içermeli"),
  product: z.string().trim().min(1).optional().nullable(),
  summary: z.string().trim().min(1).optional().nullable(),
  categoryId: z.string().trim().min(1).optional().nullable(),
  subcategoryId: z.string().trim().min(1).optional().nullable(),
});
// Update guide (category/subcategory/product/summary/title/slug)
app.patch("/api/admin/guides/:id", adminGuard, async (req, res) => {
  const { id } = req.params;

  const existing = await prisma.guide.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ error: "Guide not found" });

  const {
    title,
    slug,
    product,
    summary,
    categoryId,
    subcategoryId,
  } = req.body ?? {};

  // category/subcategory doğrulama (DB tabanlı)
  if (categoryId !== undefined) {
    if (!categoryId) return res.status(400).json({ error: "categoryId boş olamaz" });

    const cat = await prisma.category.findUnique({
      where: { id: String(categoryId) },
      include: { children: true },
    });
    if (!cat) return res.status(400).json({ error: "Geçersiz categoryId" });

    const hasChildren = (cat.children?.length ?? 0) > 0;

    // alt kategori zorunluluğu: seçilen category'nin child'ı varsa subcategoryId zorunlu
    if (hasChildren) {
      if (!subcategoryId) {
        return res.status(400).json({ error: "Bu kategori için subcategoryId zorunlu" });
      }

      const sub = await prisma.category.findFirst({
        where: { id: String(subcategoryId), parentId: cat.id },
      });
      if (!sub) {
        return res.status(400).json({ error: "subcategoryId bu category'nin altı değil" });
      }
    } else {
      // parent category’nin child’ı yoksa subcategory null olmalı
      // kullanıcı yanlışlıkla gönderirse temizleyelim
    }
  }

  // slug değişiyorsa basit regex
  if (typeof slug === "string" && !/^[a-z0-9-]+$/i.test(slug.trim())) {
    return res.status(400).json({ error: "slug sadece harf/rakam/- içermeli" });
  }

  try {
    const updated = await prisma.guide.update({
      where: { id },
      data: {
        title: typeof title === "string" ? title.trim() : undefined,
        slug: typeof slug === "string" ? slug.trim() : undefined,
        product: typeof product === "string" ? product.trim() : product === null ? null : undefined,
        summary: typeof summary === "string" ? summary.trim() : summary === null ? null : undefined,

        // kategori güncelleme
        categoryId: categoryId === undefined ? undefined : String(categoryId),
        subcategoryId:
          categoryId === undefined
            ? undefined
            : (subcategoryId ? String(subcategoryId) : null),
      },
    });

    res.json(updated);
  } catch (e: any) {
    // unique slug vs.
    res.status(400).json({ error: e?.message || "Update failed" });
  }
});


app.post("/api/admin/guides", adminGuard, async (req, res) => {
  // senin projede validators.ts var; ama burada DB categoryId yapısına geçiyoruz.
  // İstersen GuideCreateSchema yerine bunu kullan.
  const parsed = CreateGuideSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  // Update guide category/subcategory
  const GuideCategoryPatchSchema = z.object({
    categoryId: z.string().trim().min(1).nullable().optional(),
    subcategoryId: z.string().trim().min(1).nullable().optional(),
  });

  app.patch("/api/admin/guides/:id", adminGuard, async (req, res) => {
    const { id } = req.params;

    const guide = await prisma.guide.findUnique({ where: { id } });
    if (!guide) return res.status(404).json({ error: "Guide not found" });

    const parsed = GuideCategoryPatchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(parsed.error.flatten());

    const categoryId = parsed.data.categoryId ?? null;
    const subcategoryId = parsed.data.subcategoryId ?? null;

    // subcategoryId varsa categoryId zorunlu
    if (!categoryId && subcategoryId) {
      return res.status(400).json({ error: "subcategoryId gönderiyorsan categoryId de göndermelisin" });
    }

    // categoryId doğrula
    if (categoryId) {
      const cat = await prisma.category.findUnique({ where: { id: categoryId } });
      if (!cat) return res.status(400).json({ error: "categoryId geçersiz" });
    }

    // subcategoryId doğrula + parent ilişkisi doğrula
    if (subcategoryId) {
      const sub = await prisma.category.findUnique({ where: { id: subcategoryId } });
      if (!sub) return res.status(400).json({ error: "subcategoryId geçersiz" });
      if (sub.parentId !== categoryId) {
        return res.status(400).json({ error: "subcategoryId, categoryId'nin child'ı değil" });
      }
    }

    const updated = await prisma.guide.update({
      where: { id },
      data: {
        categoryId,
        subcategoryId,
      },
    });

    res.json(updated);
  });

  // subcategoryId varsa categoryId zorunlu
  if (!parsed.data.categoryId && parsed.data.subcategoryId) {
    return res.status(400).json({ error: "subcategoryId gönderiyorsan categoryId de göndermelisin" });
  }

  // categoryId doğrula
  if (parsed.data.categoryId) {
    const cat = await prisma.category.findUnique({ where: { id: parsed.data.categoryId } });
    if (!cat) return res.status(400).json({ error: "categoryId geçersiz" });
  }

  // subcategoryId doğrula + parent ilişkisi doğrula
  if (parsed.data.subcategoryId) {
    const sub = await prisma.category.findUnique({ where: { id: parsed.data.subcategoryId } });
    if (!sub) return res.status(400).json({ error: "subcategoryId geçersiz" });

    if (sub.parentId !== parsed.data.categoryId) {
      return res.status(400).json({ error: "subcategoryId, categoryId'nin child'ı değil" });
    }
  }

  const created = await prisma.guide.create({
    data: {
      title: parsed.data.title,
      slug: parsed.data.slug,
      product: parsed.data.product ?? null,
      summary: parsed.data.summary ?? null,
      categoryId: parsed.data.categoryId ?? null,
      subcategoryId: parsed.data.subcategoryId ?? null,
    },
  });

  res.json(created);
});

// Create step under guide by slug
app.post("/api/admin/guides/:slug/steps", adminGuard, async (req, res) => {
  const { slug } = req.params;

  const guide = await prisma.guide.findUnique({ where: { slug } });
  if (!guide) return res.status(404).json({ error: "Guide not found" });

  const parsed = StepCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());

  const created = await prisma.guideStep.create({
    data: {
      guideId: guide.id,
      stepOrder: parsed.data.stepOrder,
      title: parsed.data.title,
      description: parsed.data.description,
      gifUrl: parsed.data.gifUrl,
    },
  });

  res.json(created);
});

// Upload file (gif/mp4/webm)
app.post("/api/admin/upload", adminGuard, upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });

  const base = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get("host")}`;
  const url = `${base}/uploads/${req.file.filename}`;
  res.json({ url });
});

// Delete step
app.delete("/api/admin/steps/:id", adminGuard, async (req, res) => {
  const { id } = req.params;

  const existing = await prisma.guideStep.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ error: "Step not found" });

  await prisma.guideStep.delete({ where: { id } });
  res.json({ ok: true });
});

// Update step (gifUrl/title/description/stepOrder)
app.patch("/api/admin/steps/:id", adminGuard, async (req, res) => {
  const { id } = req.params;

  const existing = await prisma.guideStep.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ error: "Step not found" });

  const { title, description, gifUrl, stepOrder } = req.body ?? {};

  const stepOrderNum =
    stepOrder === undefined || stepOrder === null ? undefined : Number(stepOrder);

  const updated = await prisma.guideStep.update({
    where: { id },
    data: {
      title: typeof title === "string" ? title : undefined,
      description: typeof description === "string" || description === null ? description : undefined,
      gifUrl: typeof gifUrl === "string" || gifUrl === null ? gifUrl : undefined,
      stepOrder: Number.isInteger(stepOrderNum) ? stepOrderNum : undefined,
    },
  });

  res.json(updated);
});

// 9) Start
const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log(`Backend running on :${port}`));
