import winston from 'winston';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const customFormat = winston.format.printf(({ level, message, service }) => {
    return `[${level}] [${service}]: ${message.trim()}`;
});

const logger = winston.createLogger({
    level: 'info',
    defaultMeta: { service: 'notification-service' },
    format: winston.format.combine(
        winston.format.timestamp(),
        customFormat
    ),
    transports: [
        new winston.transports.Console(),
        new winston.transports.File({
            filename: path.join(__dirname, '../logs/app.log'),
        }),
        new winston.transports.File({
            filename: path.join(__dirname, '../logs/app.json'),
            format: winston.format.combine(
                winston.format.timestamp(),
                winston.format.json()
            ),
        }),
    ],
});

logger.stream = {
    write: (message) => {
        logger.info(message);
    },
};

export default logger;
