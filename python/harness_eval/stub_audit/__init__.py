"""Find hollow code: empty bodies, placeholders and swallowed errors (plan §11.3)."""

from harness_eval.stub_audit.audit import audit_file, audit_source, language_of
from harness_eval.stub_audit.model import Finding

__all__ = ["Finding", "audit_file", "audit_source", "language_of"]
