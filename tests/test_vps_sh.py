"""scripts/vps.sh : ce qui tourne sur l'ordinateur de la personne (Windows avec Git Bash, macOS, Linux)."""
import json
import os
import shutil
import subprocess
import sys
import unittest

from outils import BASH, ROOT, Bac, posix

VPS = os.path.join(ROOT, "scripts", "vps.sh")
KEYGEN = shutil.which("ssh-keygen")
# Fausse sortie de ssh : « ssh -G » donne la clé, toute connexion échoue avec le message voulu.
FAUX_SSH = r'''case "$1" in
  -G) printf 'user x\nidentityfile %s\n' "${FAUSSE_CLE:-/absent}"; exit 0 ;;
esac
[ -z "${FAUX_MESSAGE:-}" ] || { printf '%s\n' "$FAUX_MESSAGE" >&2; exit 255; }
printf 'arg=%s\n' "$@"'''


@unittest.skipUnless(BASH, "bash introuvable")
class Vps(unittest.TestCase):
    def setUp(self):
        self.bac = Bac()
        self.addCleanup(self.bac.close)
        self.bac.command("ssh", FAUX_SSH)
        # Python réel par une fausse commande : le PATH réduit du test ne contient pas forcément le vrai.
        self.python = f'exec "{posix(sys.executable)}" "$@"'
        self.bac.command("python3", self.python)
        self.cible("mon-vps")

    def cible(self, host, **target):
        self.bac.write(".ottho-hermes/state.json", json.dumps({"target": {"mode": "ssh", "host": host, **target}}, ensure_ascii=False))

    def vps(self, *args, **env):
        # SSH_AUTH_SOCK posé : sous Windows, vps.sh ne va pas chercher le vrai ssh du système.
        return self.bac.bash(VPS, *args, env={"SSH_AUTH_SOCK": "/absent", **env})

    # ------------------------------------------------------------ Python de l'ordinateur
    def test_raccourci_microsoft_store_ignore(self):
        self.bac.command("python3", "echo 'Python was not found' >&2; exit 49")
        self.bac.command("python", self.python)
        r = self.vps("plan", "validate", posix(os.path.join(ROOT, "tests", "fixtures", "plan-une-cellule.json")))
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_lanceur_py_utilise(self):
        for name in ("python3", "python"):
            self.bac.command(name, "exit 49")
        self.bac.command("py", '[ "$1" = -3 ] || exit 9; shift; ' + self.python)
        r = self.vps("plan", "validate", posix(os.path.join(ROOT, "tests", "fixtures", "plan-une-cellule.json")))
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_python_absent_refuse_des_link(self):
        for name in ("python3", "python", "py"):
            self.bac.command(name, "exit 49")
        r = self.vps("link")
        self.assertEqual(r.returncode, 2)
        self.assertIn("python.org", r.stderr)
        self.assertFalse(os.path.exists(self.bac.path(".ottho-hermes", "vps")))

    def test_lanceur_depuis_un_dossier_avec_espace_et_accent(self):
        for rel in ("scripts/vps.sh", "scripts/validate_change.py", "kit/lib/plan.py"):
            dest = self.bac.path("Plugins à moi", *rel.split("/"))
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copy(os.path.join(ROOT, *rel.split("/")), dest)
        r = self.bac.bash(self.bac.path("Plugins à moi", "scripts", "vps.sh"), "link")
        self.assertIn("LINK_OK", r.stdout, r.stderr)
        shutil.copy(os.path.join(ROOT, "tests", "fixtures", "plan-une-cellule.json"), self.bac.path(".ottho-hermes", "plan.json"))
        r = self.bac.bash(self.bac.path(".ottho-hermes", "vps"), "plan", "validate")
        self.assertEqual((r.returncode, r.stdout.strip()), (0, "ok"), r.stderr)

    def test_arguments_transmis_tels_quels(self):
        self.bac.write(".ottho-hermes/state.json", json.dumps({"target": {"mode": "local"}}))
        # Par un script : la ligne de commande de Windows abîmerait elle-même les guillemets.
        script = self.bac.write("appel.sh", f"""bash "{posix(VPS)}" raw printf '%s|' 'deux mots' 'é"$HOME' "l'été" 'a;b'\n""")
        r = self.bac.bash(script)
        self.assertEqual(r.stdout, 'deux mots|é"$HOME|l\'été|a;b|', r.stderr)

    # ------------------------------------------------------------ hôte
    def test_hote_qui_ressemble_a_une_option_refuse(self):
        essais = [(h, ("raw", "id")) for h in ("x@-oProxyCommand=y", "mon vps", "vps;id", "$(id)", "vps\nid", "")]
        for host, cmd in essais + [("-oProxyCommand=touch pwned", c) for c in (("check",), ("raw", "id"), ("cmd", "status"))]:
            self.cible(host)
            r = self.vps(*cmd)
            self.assertEqual(r.returncode, 2, (host, cmd, r.stdout))
            self.assertIn("target.host", r.stderr)
        self.assertEqual(self.bac.calls("ssh "), [])

    def test_formes_d_hote_acceptees(self):
        for host in ("ubuntu@vps-1.exemple.fr", "root@2001:db8::1", "ssh://root@203.0.113.5:2222"):
            self.cible(host)
            self.assertIn(f"arg={host}\n", self.vps("raw", "id").stdout, host)

    def test_options_ssh_fermees_avant_l_hote(self):
        r = self.vps("raw", "id", "-u")
        args = [l[4:] for l in r.stdout.splitlines() if l.startswith("arg=")]
        self.assertEqual(args[-3:], ["--", "mon-vps", "id -u"])
        self.assertIn("BatchMode=yes", args)

    def test_chemin_du_serveur_non_converti(self):
        r = self.vps("run", "status")
        self.assertIn("arg=sudo -n /usr/local/sbin/ottho-hermes status", r.stdout)

    # ------------------------------------------------------------ messages de check
    def raison(self, message, **env):
        r = self.vps("check", FAUX_MESSAGE=message, **env)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("SSH_KO : mon-vps", r.stdout)
        self.assertIn(message.splitlines()[-1], r.stdout)  # message d'origine gardé
        return r.stdout

    def test_messages_ssh_utiles(self):
        self.assertIn("inconnu de cet ordinateur", self.raison("No ED25519 host key is known for x.\nHost key verification failed."))
        self.assertIn("a changé", self.raison("@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed."))
        self.assertIn("refuse ta clé", self.raison("x@mon-vps: Permission denied (publickey)."))
        self.assertIn("alias", self.raison("ssh: Could not resolve hostname mon-vps: Name or service not known"))
        self.assertIn("injoignable", self.raison("ssh: connect to host mon-vps port 22: Connection timed out"))

    @unittest.skipUnless(KEYGEN, "ssh-keygen absent")
    def test_cle_avec_phrase_de_passe_reconnue(self):
        for phrase, attendu in (("une phrase", "ssh-add"), ("", "refuse ta clé")):
            cle = self.bac.path(f"cle_{len(phrase)}")
            subprocess.run([KEYGEN, "-q", "-t", "ed25519", "-N", phrase, "-f", cle], check=True, capture_output=True)
            self.assertIn(attendu, self.raison("x@mon-vps: Permission denied (publickey).", FAUSSE_CLE=posix(cle)))

    # ------------------------------------------------------------ commandes affichées, aide
    def test_commande_affichee_sans_sudo_en_root(self):
        self.assertEqual(self.vps("cmd", "secret", "help").stdout.strip(), "ssh -t mon-vps sudo ottho-hermes secret help")
        self.cible("root@203.0.113.5", user_is_root=True)
        self.assertEqual(self.vps("cmd", "secret", "help").stdout.strip(),
                         "ssh -t root@203.0.113.5 /usr/local/sbin/ottho-hermes secret help")

    def test_aide_complete_sans_cible(self):
        os.unlink(self.bac.path(".ottho-hermes", "state.json"))
        r = self.vps("help")
        self.assertEqual(r.returncode, 0)
        for cmd in ("link", "plan", "change-check", "check", "upload", "push-plan", "run", "raw", "cmd"):
            self.assertRegex(r.stdout, rf"(?m)^  vps\.sh {cmd}\b")
        self.cible("mon-vps")
        self.assertEqual(self.vps("inconnue").returncode, 2)


if __name__ == "__main__":
    unittest.main()
