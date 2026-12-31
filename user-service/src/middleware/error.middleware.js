// middlewares/error.middleware.js
const errorMiddleware = (err, req, res, next) => {
  const statusCode = err.statusCode || 500;
  const status = err.status || 'error';

  res.status(statusCode).json({
    status,
    message: err.message || 'Internal Server Error',
    // Include stack trace only during development
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
}
export default errorMiddleware;