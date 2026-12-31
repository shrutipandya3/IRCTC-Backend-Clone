import morgan from 'morgan';
import logger from '../config/logger.js';

const morganFormat = '[:method] :url - status: :status';

const reqLogger = morgan(morganFormat, {
    stream: logger.stream
});

export default reqLogger;