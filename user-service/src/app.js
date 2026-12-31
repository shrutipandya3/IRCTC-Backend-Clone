import express from 'express';
import cookieParser from 'cookie-parser';
import reqLogger from './middleware/reqLogger.js';
import errorMiddleware from './middleware/error.middleware.js';
import { NotFoundError } from './utils/error.js';
import authRoutes from "./routes/auth.route.js";
import userRoutes from "./routes/user.route.js";

const app = express();

app.use(reqLogger);
app.use(cookieParser());
app.use(express.json());

app.get("/health", (req, res) => {
    res.status(200).json({
        status: "success",
        message: "User service running correctly"
    })
})

// Mount routes BEFORE the 404 catch-all, otherwise they are never reached
app.use('/auth', authRoutes);
app.use('/user', userRoutes);

// Optional: Catch-all for undefined routes (404)
app.use((req, res, next) => {
    next(new NotFoundError(`Cannot find ${req.originalUrl} on this server`));
});

// Error middleware LAST (always at the bottom)
app.use(errorMiddleware);

export default app;