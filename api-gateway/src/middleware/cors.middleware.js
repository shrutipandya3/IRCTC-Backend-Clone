import cors from 'cors';
import { config } from '../config/config.js';

const corsOptions = {
    origin: config.cors.allowedOrigins,
    credentials: true, // Required for browsers to send and receive cookies cross-origin
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
};

const corsMiddleware = cors(corsOptions);

export default corsMiddleware;