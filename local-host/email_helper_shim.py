# Lets email-idle.py reuse email-helper.py's Vault reader and IMAP login (the hyphenated name can't be imported directly).
import importlib.util, os
_spec = importlib.util.spec_from_file_location("email_helper", os.path.join(os.path.dirname(os.path.abspath(__file__)), "email-helper.py"))
_mod = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_mod)
load_env, connect_imap = _mod.load_env, _mod.connect_imap
