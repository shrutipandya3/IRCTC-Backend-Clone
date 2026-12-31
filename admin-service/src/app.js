import express from 'express';
import reqLogger from './middleware/reqLogger.js';
import errorMiddleware from './middleware/error.middleware.js';
import { NotFoundError } from './utils/error.js';
import stationRoutes from './routes/station.routes.js';
import trainRoutes from './routes/train.routes.js';

const app = express();

app.use(reqLogger);
app.use(express.json());

app.get("/health", (req, res) => {
    res.status(200).json({
        status: "success",
        message: "Admin service running correctly"
    })
})

// Mount routes BEFORE the 404 catch-all, otherwise they are never reached
app.use('/station', stationRoutes);
app.use('/train', trainRoutes);


// Optional: Catch-all for undefined routes (404)
app.use((req, res, next) => {
    next(new NotFoundError(`Cannot find ${req.originalUrl} on this server`));
});

// Error middleware LAST (always at the bottom)
app.use(errorMiddleware);

export default app;