/**
 * Validates and replaces req.body / req.query / req.params with parsed Zod output.
 * Unknown keys are stripped by the schemas, so clients cannot inject fields like user_id.
 */
export const validate =
  ({ body, query, params } = {}) =>
  (req, _res, next) => {
    try {
      if (params) req.params = params.parse(req.params);
      if (query) req.validatedQuery = query.parse(req.query);
      if (body) req.body = body.parse(req.body ?? {});
      next();
    } catch (err) {
      next(err);
    }
  };
