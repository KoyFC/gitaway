#pragma once

// The roots of Let's Encrypt, which signs the certificates of Tailscale. In PEM format.
// The SHA-256 fingerprints are next to each one, to compare them with letsencrypt.org/certificates
extern const char ROOT_CERTIFICATES[];
