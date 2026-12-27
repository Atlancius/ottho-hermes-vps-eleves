"""Étapes du serveur lancées pour de vrai sous Linux, dans un dossier jetable, avec de fausses commandes système
(docker, ufw, ss…) : rien n'est touché hors du dossier de test, aucun droit root n'est nécessaire."""
import json
import os
import re
import subprocess
import unittest

from outils import LINUX, ROOT, Bac

KIT = os.path.join(ROOT, "kit")
# docker : conteneurs « en marche » lus dans le fichier marche ; pairs Hermes dans pairs/<profil>.
FAUX_DOCKER = r'''B="$(dirname "$(dirname "$0")")"
case "$1" in
  network) exit 0 ;;
  inspect)
    ctr="${@: -1}"
    grep -qx "$ctr" "$B/marche" 2>/dev/null && en=true || en=false
    case "$*" in
      *State.Running*) echo "$en" ;;
      *State.Health*) [ "$en" = true ] && echo healthy || echo exited ;;
      *) [ "$en" = true ] || exit 1; echo "[]" ;;
    esac ;;
  stop) ctr="${@: -1}"; grep -vx "$ctr" "$B/marche" >"$B/m2" || true; mv "$B/m2" "$B/marche" ;;
  start) echo "$2" >>"$B/marche" ;;
  compose) [ -z "${COMPOSE_KO:-}" ] || exit 1; ctr="hermes-$(basename "$PWD")"; grep -vx "$ctr" "$B/marche" >"$B/m2" || true; mv "$B/m2" "$B/marche" ;;
  exec)
    case "$*" in
      *" peer list"*) prof="$(sed 's/.* -p \([^ ]*\) peer.*/\1/' <<<"$*")"; cat "$B/pairs/$prof" 2>/dev/null ;;
    esac ;;
  ps) cat "$B/ps" 2>/dev/null ;;
  version) echo "${DOCKER_VERSION:-29.0.0}" ;;
esac
exit 0'''


@unittest.skipUnless(LINUX, "étapes du serveur : Linux seulement")
class Etapes(unittest.TestCase):
    def setUp(self):
        self.bac = Bac()
        self.addCleanup(self.bac.close)
        b = self.bac
        b.command("docker", FAUX_DOCKER)
        b.command("id", '[ "$1" = -u ] && echo 0 || /usr/bin/id "$@"')
        b.command("chown", "exit 0")
        # install réel, sans changement de propriétaire (le test ne tourne pas en root).
        b.command("install", 'a=(); while [ $# -gt 0 ]; do case "$1" in -o|-g) shift ;; *) a+=("$1") ;; esac; shift; done; exec /usr/bin/install "${a[@]}"')
        for d in ("oh/state", "docker/cells/_shared/hooks", "docker/cells/_shared/org", "log"):
            os.makedirs(b.path(*d.split("/")))
        for f in ("team_perimeter.py", "ottho_env_set.py"):
            b.write(f"docker/cells/_shared/hooks/{f}", "x\n")
        b.write("marche", "hermes-direction\nhermes-equipes\n")
        with open(os.path.join(ROOT, "tests", "fixtures", "plan-deux-cellules.json"), encoding="utf-8") as fh:
            self.plan = json.load(fh)
        self.save_plan()
        for a in self.plan["agents"]:
            b.write(f"docker/cells/{a['cell']}/data/profiles/{a['profile']}/SOUL.md", f"# {a['name']}\n")
        for i, c in enumerate(("direction", "equipes")):
            b.write(f"docker/cells/{c}/docker-compose.yml",
                    f'      HERMES_UID: "{10001 + i}"\n        ipv4_address: 172.31.20.{10 + i}\n')

    def save_plan(self):
        self.bac.write("oh/plan.json", json.dumps(self.plan, ensure_ascii=False))

    def drop(self, cell=None, agent=None):
        self.plan["cells"] = [c for c in self.plan["cells"] if c["id"] != cell]
        self.plan["agents"] = [a for a in self.plan["agents"] if a["cell"] != cell and a["id"] != agent]
        self.save_plan()

    def step(self, name, *args, stdin=subprocess.DEVNULL, **env):
        b = self.bac
        return b.bash(os.path.join(KIT, "steps", f"{name}.sh"), *args, stdin=stdin, env={
            "OH_KIT": KIT, "OH_ROOT": b.path("oh"), "OH_DOCKER_ROOT": b.path("docker"), "OH_LOG_DIR": b.path("log"), **env})

    def exists(self, rel):
        return os.path.exists(self.bac.path(*rel.split("/")))


class Retrait(Etapes):
    def ecarte(self):
        d = self.bac.path("docker", "_retires")
        return os.listdir(d) if os.path.isdir(d) else []

    def archives(self):
        return [f for _, _, fs in os.walk(self.bac.path("oh", "backups")) for f in fs]

    def test_refus_si_encore_dans_le_plan(self):
        for args in (("agent", "veille"), ("cellule", "equipes"), ("agent", "inconnu"), ("agent", "../veille"), ("agent",), ("x", "y")):
            r = self.step("retire", *args)
            self.assertEqual(r.returncode, 1, (args, r.stdout))
        self.assertEqual(self.bac.calls("docker stop"), [])
        self.assertEqual((self.ecarte(), self.archives()), ([], []))

    def test_simulation_ne_touche_a_rien(self):
        self.drop(agent="redacteur")
        r = self.step("retire", "agent", "redacteur", "--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(self.exists("docker/cells/equipes/data/profiles/redacteur"))
        self.assertEqual(self.bac.calls("docker stop"), [])
        self.assertEqual(self.archives(), [])

    def test_agent(self):
        self.drop(agent="redacteur")
        self.bac.write("pairs/veille", "redacteur\thttp://x\t[key set]\n")
        r = self.step("retire", "agent", "redacteur")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertFalse(self.exists("docker/cells/equipes/data/profiles/redacteur"))
        self.assertTrue(self.exists("docker/cells/equipes/data/profiles/veille/SOUL.md"))
        self.assertEqual(len(self.ecarte()), 1)
        self.assertEqual(self.archives(), ["retire-agent-redacteur.tar.gz"])
        self.assertIn("hermes-equipes", self.bac.read("marche"))              # cellule relancée
        self.assertEqual(len(self.bac.calls("docker exec -u hermes hermes-equipes hermes -p veille peer remove redacteur")), 1)
        for mot in ("@BotFather", "clé de modèle", "sudo mv"):
            self.assertIn(mot, r.stdout)
        # Droits de l'archive et du dossier : root seulement (secrets).
        for base, dirs, files in os.walk(self.bac.path("oh", "backups")):
            for f in files:
                self.assertEqual(os.stat(os.path.join(base, f)).st_mode & 0o077, 0)
        self.assertEqual(os.stat(self.bac.path("docker", "_retires")).st_mode & 0o777, 0o700)

    def test_cellule_et_numero_reserve(self):
        self.drop(cell="equipes")
        self.bac.write("pairs/maitre", "veille\thttp://x\t[key set]\n")
        r = self.step("retire", "cellule", "equipes")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertFalse(self.exists("docker/cells/equipes"))
        self.assertEqual(len(self.ecarte()), 1)
        self.assertEqual(self.archives(), ["retire-cellule-equipes.tar.gz"])
        self.assertNotIn("hermes-equipes", self.bac.read("marche"))
        reg = json.loads(self.bac.read("oh/state/cells.json"))
        self.assertEqual(reg["equipes"]["uid"], 10002)
        self.assertEqual(reg["equipes"]["retired"], self.bac.path("docker", "_retires", self.ecarte()[0]))
        self.assertTrue(self.bac.calls("docker exec -u hermes hermes-direction hermes -p maitre peer remove veille"))

    def test_archive_impossible_cellule_relancee(self):
        self.drop(agent="redacteur")
        self.bac.command("tar", "exit 2")
        r = self.step("retire", "agent", "redacteur")
        self.assertEqual(r.returncode, 1)
        self.assertTrue(self.exists("docker/cells/equipes/data/profiles/redacteur/SOUL.md"))
        self.assertIn("hermes-equipes", self.bac.read("marche"))
        self.assertEqual(self.ecarte(), [])

    def test_conteneur_non_retire_cellule_laissee(self):
        self.drop(cell="equipes")
        r = self.step("retire", "cellule", "equipes", COMPOSE_KO="1")
        self.assertEqual(r.returncode, 1)
        self.assertTrue(self.exists("docker/cells/equipes/data"))
        self.assertIn("hermes-equipes", self.bac.read("marche"))

    def test_disque_plein_refuse_avant_l_arret(self):
        self.drop(agent="redacteur")
        self.bac.command("df", "printf 'x\\nx 1 1 10 99%% /\\n'")
        r = self.step("retire", "agent", "redacteur")
        self.assertEqual(r.returncode, 1)
        self.assertIn("Espace disque", r.stderr)
        self.assertEqual(self.bac.calls("docker stop"), [])


class CiblesInconnues(Etapes):
    """« --only » ou une cellule mal orthographiée : échec, au lieu d'un succès sans effet."""

    def test_deploy(self):
        r = self.step("deploy", "--only", "equipe")
        self.assertEqual(r.returncode, 1)
        self.assertIn("Cellule inconnue dans le plan : equipe", r.stderr)

    def test_security(self):
        r = self.step("security", "--only", "parefeu")
        self.assertEqual(r.returncode, 1)
        self.assertIn("Partie inconnue : parefeu", r.stderr)

    def test_secret_model(self):
        maitre, esclave = os.openpty()  # la commande exige un terminal
        try:
            r = self.step("secret", "model", "OPENROUTER_API_KEY", "equipe", stdin=esclave)
        finally:
            os.close(maitre)
            os.close(esclave)
        self.assertEqual(r.returncode, 1)
        self.assertIn("Cellule inconnue dans le plan : equipe", r.stderr)

    def test_aide_des_secrets_complete(self):
        with open(os.path.join(KIT, "steps", "secret.sh"), encoding="utf-8") as fh:
            lignes = re.findall(r"^#   (sudo ottho-hermes secret .*)$", fh.read(), re.M)
        aide = self.step("secret", "help").stdout
        self.assertGreater(len(lignes), 5)
        for ligne in lignes:
            self.assertIn(ligne, aide)

    def test_deploy_enregistre_les_numeros(self):
        self.plan["cells"].reverse()  # ordre du plan changé après une installation 2.1.x
        self.save_plan()
        self.step("deploy")  # s'arrête plus loin (pas d'image) : le registre et le hook sont déjà écrits
        for f in ("team_perimeter.py", "ottho_env_set.py"):  # une installation mise à jour reçoit le hook du kit
            with open(self.bac.path("docker", "cells", "_shared", "hooks", f), "rb") as a, \
                    open(os.path.join(KIT, "templates", "hooks", f), "rb") as b:
                self.assertEqual(a.read(), b.read(), f)
        reg = json.loads(self.bac.read("oh/state/cells.json"))
        self.assertEqual({c: r["uid"] for c, r in reg.items()}, {"direction": 10001, "equipes": 10002})


class EcritureDeFichier(Etapes):
    def ecrire(self, commande):
        script = self.bac.write("essai.sh", '. "$OH_KIT/lib/common.sh"\n' + commande + ' | write_file "$1" 644\n')
        return self.bac.bash(script, self.bac.path("cible.txt"), env={
            "OH_KIT": KIT, "OH_ROOT": self.bac.path("oh"), "OH_LOG_DIR": self.bac.path("log")})

    def test_rendu_en_echec_ne_vide_pas_le_fichier(self):
        self.bac.write("cible.txt", "contenu en place\n")
        for commande in ("false", "printf '\\n'", "(exit 3)"):
            self.assertNotEqual(self.ecrire(commande).returncode, 0)
            self.assertEqual(self.bac.read("cible.txt"), "contenu en place\n")
        self.assertEqual([f for f in os.listdir(self.bac.dir) if f.startswith(".oh-tmp")], [])

    def test_ecriture_normale_et_sauvegarde(self):
        self.bac.write("cible.txt", "ancien\n")
        self.assertEqual(self.ecrire("echo nouveau").returncode, 0)
        self.assertEqual(self.bac.read("cible.txt"), "nouveau\n")
        self.assertTrue(any("cible.txt" in fs for _, _, fs in os.walk(self.bac.path("oh", "backups"))))


class PareFeu(Etapes):
    def setUp(self):
        super().setUp()
        b = self.bac
        b.command("sshd", "printf 'port 22\\nport 2222\\nlistenaddress [::]:22\\n'")
        b.command("ss", r'''case "$1" in
  -Htlnp) printf 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))\n'
          [ -z "${TCP_EN_PLUS:-}" ] || printf 'LISTEN 0 128 *:%s *:* users:(("panel",pid=2,fd=3))\n' "$TCP_EN_PLUS" ;;
  -Hulnp) printf 'UNCONN 0 0 127.0.0.53%%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=3,fd=1))\n'
          printf 'UNCONN 0 0 203.0.113.5%%eth0:68 0.0.0.0:* users:(("systemd-network",pid=4,fd=1))\n'
          [ -z "${UDP_EN_PLUS:-}" ] || printf 'UNCONN 0 0 0.0.0.0:%s 0.0.0.0:*\nUNCONN 0 0 [::]:%s [::]:*\n' "$UDP_EN_PLUS" "$UDP_EN_PLUS" ;;
esac''')
        b.command("ip", "echo '1: lo inet 127.0.0.1/8 scope host lo'")
        b.command("dpkg", "exit 0")
        b.command("ufw", "[ \"$1\" != status ] || printf '22/tcp ALLOW Anywhere\\n2222/tcp ALLOW Anywhere\\n'")

    def ufw(self, *args, **env):
        r = self.step("security", "--only", "ufw", *args, **env)
        return r, [c for c in self.bac.calls("ufw ") if "enable" in c or "allow" in c]

    def test_service_udp_jamais_coupe_sans_prevenir(self):
        r, regles = self.ufw(UDP_EN_PLUS="51820")
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertIn("51820/udp", r.stderr)
        self.assertEqual(regles, [])

    def test_port_udp_garde_ouvert(self):
        r, regles = self.ufw("--allow-port", "51820/udp", UDP_EN_PLUS="51820")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("ufw allow 51820/udp comment Service existant", regles)
        self.assertIn("ufw --force enable", regles)
        for p in ("22/tcp", "2222/tcp"):
            self.assertLess(regles.index(f"ufw allow {p} comment SSH"), regles.index("ufw --force enable"))

    def test_tcp_inchange(self):
        r, _ = self.ufw(TCP_EN_PLUS="8443")
        self.assertEqual(r.returncode, 1)
        self.assertIn("8443 (panel)", r.stderr)
        r, regles = self.ufw("--allow-port", "8443", TCP_EN_PLUS="8443")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("ufw allow 8443/tcp comment Service existant", regles)
        # Même numéro, autre protocole : ne suffit pas.
        self.assertEqual(self.ufw("--allow-port", "8443/udp", TCP_EN_PLUS="8443")[0].returncode, 1)

    def test_rien_en_plus(self):
        self.assertEqual(self.ufw()[0].returncode, 0)

    def test_port_invalide(self):
        for port in ("0", "70000", "80/icmp", "abc", ""):
            r, _ = self.ufw("--allow-port", port)
            self.assertEqual(r.returncode, 1, port)
            self.assertIn("--allow-port", r.stderr)


class Aiguillage(Etapes):
    def test_compte_du_cockpit(self):
        with open(os.path.join(KIT, "bin", "ottho-hermes"), encoding="utf-8") as fh:
            self.bac.write("k/bin/ottho-hermes", fh.read())
        self.bac.write("k/steps/cockpit.sh", 'echo "recu:$*"\n')
        for commande, option in (("cockpit-enroll", "--enroll"), ("cockpit-reset", "--reset-account")):
            r = self.bac.bash(self.bac.path("k", "bin", "ottho-hermes"), commande)
            self.assertEqual((r.returncode, r.stdout), (0, f"recu:{option}\n"), r.stderr)


class Prepare(Etapes):
    def test_conteneurs_en_marche_annonces_avant_de_remplacer_docker(self):
        for name in ("apt-get", "curl", "systemctl", "dpkg", "sysctl"):
            self.bac.command(name, "exit 0")
        self.bac.write("ps", "mon-site\nbase-de-donnees\n")
        r = self.step("prepare", "--install-docker", DOCKER_VERSION="20.10.0")
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertIn("mon-site base-de-donnees", r.stderr)
        self.assertIn("--restart-docker", r.stderr)
        self.assertEqual(self.bac.calls("apt-get"), [])


if __name__ == "__main__":
    unittest.main()
