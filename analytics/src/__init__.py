"""EventFlow analytics: synthetic data, ETL, features, attendance forecasting and evaluation."""
import warnings

# NumPy 2.x linked against macOS Accelerate emits spurious "encountered in matmul" warnings even
# for small finite inputs (a plain random matrix product triggers it). Results are unaffected,
# so only that exact message is silenced.
warnings.filterwarnings("ignore", message=r".* encountered in matmul", category=RuntimeWarning)
