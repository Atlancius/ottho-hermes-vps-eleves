// Mode démo : horloge du « serveur » fictif.
// La démo simule un poste qui retarde d'environ 14 min sur le serveur, pour vérifier
// que le cockpit calcule bien ses « il y a … » sur l'heure du serveur (en-tête Date simulé).
export const MOCK_SERVER_DRIFT_MS = 14 * 60_000;
export const mockNow = (): number => Date.now() + MOCK_SERVER_DRIFT_MS;
