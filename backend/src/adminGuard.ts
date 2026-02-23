import type { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload as JwtBasePayload } from "jsonwebtoken";

/**
 * Token içine koyduğumuz payload
 * (auth.routes.ts ile uyumlu olmalı)
 */
export type AppJwtPayload = JwtBasePayload & {
  userId: string;
  username: string;
  role: string;
};

export function adminGuard(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "Authorization header missing or invalid (Bearer token required)",
    });
  }

  const token = authHeader.substring(7).trim();

  if (!token) {
    return res.status(401).json({ error: "Empty Bearer token" });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    return res.status(500).json({ error: "JWT_SECRET missing in environment" });
  }

  try {
    const decoded = jwt.verify(token, secret) as AppJwtPayload;

    if (!decoded.role) {
      return res.status(401).json({ error: "Invalid token payload" });
    }

    if (decoded.role !== "admin") {
      return res.status(403).json({ error: "Admin role required" });
    }

    /**
     * İleride:
     * - audit log
     * - rate limit
     * - LDAP user mapping
     * için req.user erişilebilir olsun
     */
    (req as any).user = {
      id: decoded.userId,
      username: decoded.username,
      role: decoded.role,
    };

    return next();
  } catch (err) {
    return res.status(401).json({
      error: "Invalid or expired token",
    });
  }
}
