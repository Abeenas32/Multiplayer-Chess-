import { type Request, type Response, type NextFunction } from "express";

export function metricsMiddleware(_request: Request, _response: Response, next: NextFunction): void {
  // TODO: Add Prometheus metrics collection
  // For now, just pass through
  next();
}