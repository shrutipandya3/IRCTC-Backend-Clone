import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet'
import reqLogger from './middleware/reqLogger.js';
import corsMiddleware from './middleware/cors.middleware.js';
import errorMiddleware from './middleware/error.middleware.js';
import { NotFoundError } from './utils/error.js';
import routes from './routes/index.js';

const app = express();

app.use(helmet())
app.use(corsMiddleware);
app.use(reqLogger);
app.use(cookieParser());
app.use(express.json());

// Security: never trust x-user-id sent by a client. Only requireAuth is allowed to set it.
app.use((req, res, next) => {
    delete req.headers['x-user-id'];
    next();
});

app.get("/health", (req, res) => {
    res.status(200).json({
        status: "success",
        message: "API Gateway running correctly"
    })
})

// Mount API routes BEFORE the 404 catch-all
app.use('/api', routes);

// Optional: Catch-all for undefined routes (404)
app.use((req, res, next) => {
    next(new NotFoundError(`Cannot find ${req.originalUrl} on this server`));
});

// Error middleware LAST (always at the bottom)
app.use(errorMiddleware);

export default app;