// Wraps an async route handler so any thrown error / rejected promise
// is passed to next(), which reaches error.middleware.js
// Without this, every controller would need its own try/catch
export const asyncHandler = (fn) => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
};