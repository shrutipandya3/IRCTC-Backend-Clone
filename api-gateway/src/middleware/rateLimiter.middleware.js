// middlewares/rateLimiter.middleware.js
import rateLimit from 'express-rate-limit';
import { config } from '../config/config.js';
import { TooManyRequestsError } from '../utils/error.js';

const createLimiter = ({ windowMs, max }) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    // Send the error to error.middleware.js so the response format matches your other errors (429)
    handler: (req, res, next) => next(new TooManyRequestsError()),
  });

export const authLimiter = createLimiter(config.rateLimit.auth);
export const publicLimiter = createLimiter(config.rateLimit.public);
export const privateLimiter = createLimiter(config.rateLimit.private);