import { Router } from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { prisma } from "../prisma";

const router = Router();

function getJwtSecret() {
    const s = process.env.JWT_SECRET;
    if (!s) {
        // Prod'da kesinlikle env zorunlu olmalı.
        // Dev'de de aynı şekilde zorunlu tutmak ileride "token invalid" gibi saç baş yolduran hataları engeller.
        throw new Error("JWT_SECRET missing in env");
    }
    return s;
}

function signToken(payload: { userId: string; username: string; role?: string }) {
    return jwt.sign(payload, getJwtSecret(), { expiresIn: "8h" });
}

/**
 * Not:
 * - username: trim + lowercase yapmıyoruz (istersen yapabiliriz) çünkü bazı sistemlerde case sensitive istenebilir.
 * - password: sadece baş/son boşlukları kırpıyoruz (UI kazalarını azaltır).
 *   Eğer "şifre boşlukla başlasın/ bitsin" gibi bir policy'yi özellikle desteklemek istiyorsan trim'i kaldır.
 */

// POST /api/auth/register
router.post("/register", async (req, res) => {
    try {
        const rawUsername = req.body?.username;
        const rawPassword = req.body?.password;

        const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
        const password = typeof rawPassword === "string" ? rawPassword.trim() : "";

        if (username.length < 3) {
            return res.status(400).json({ error: "username min 3 karakter" });
        }
        if (password.length < 6) {
            return res.status(400).json({ error: "password min 6 karakter" });
        }

        const exists = await prisma.user.findUnique({
            where: { username },
            select: { id: true },
        });
        if (exists) return res.status(409).json({ error: "username zaten var" });

        const passwordHash = await bcrypt.hash(password, 12);

        const user = await prisma.user.create({
            data: {
                username,
                passwordHash,
                role: "admin",
                isActive: true,
            },
            select: { id: true, username: true, role: true, isActive: true },
        });

        const token = signToken({ userId: user.id, username: user.username, role: user.role });
        return res.json({ user: { id: user.id, username: user.username, role: user.role }, token });
    } catch (e: any) {
        return res.status(500).json({ error: e?.message ?? "register failed" });
    }
});

// POST /api/auth/login
router.post("/login", async (req, res) => {
    try {
        const rawUsername = req.body?.username;
        const rawPassword = req.body?.password;

        const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
        const password = typeof rawPassword === "string" ? rawPassword.trim() : "";

        if (!username || !password) {
            return res.status(400).json({ error: "Eksik alan" });
        }

        const user = await prisma.user.findUnique({
            where: { username },
            // compare için passwordHash lazım; seçerek netleştiriyoruz
            select: { id: true, username: true, role: true, isActive: true, passwordHash: true },
        });

        if (!user) return res.status(401).json({ error: "Hatalı kullanıcı" });
        if (user.isActive === false) return res.status(403).json({ error: "Kullanıcı pasif" });
        if (!user.passwordHash) return res.status(500).json({ error: "User passwordHash missing" });

        const ok = await bcrypt.compare(password, user.passwordHash);
        if (!ok) return res.status(401).json({ error: "Hatalı şifre" });

        const token = signToken({ userId: user.id, username: user.username, role: user.role });
        return res.json({ token, user: { id: user.id, username: user.username, role: user.role } });
    } catch (e: any) {
        return res.status(500).json({ error: e?.message ?? "login failed" });
    }
});

export default router;
