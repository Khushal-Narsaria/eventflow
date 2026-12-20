# 0007 Offline Python training with batch-scored forecasts

**Context.** Attendance forecasting is optional and advisory. Running Python inside the request path would add an operational dependency for little benefit.

**Decision.** Models are trained offline in `analytics/` (scikit-learn pipelines persisted with joblib). `python -m src.train --publish-mysql` (`npm run db:forecast`) registers the model in `model_registry` and writes rows to `attendance_forecasts` with `as_of`, model version, training cutoff and data source. The API only reads the latest stored forecast. No FastAPI service is needed. An interval is published only when its coverage was validated on held-out events.

**Consequences.** No Python at request time; forecasts can be refreshed on a schedule. Forecasts never feed the capacity rule. Results on synthetic data are labeled as such everywhere they appear.
