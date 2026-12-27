#pragma once

#define TF_PSA_CRYPTO_CONFIG_VERSION 0x01000000

#define PSA_WANT_ALG_CHACHA20_POLY1305 1
#define PSA_WANT_ALG_GCM 1
#define PSA_WANT_ALG_ECDH 1
#define PSA_WANT_ALG_ECDSA 1
#define PSA_WANT_ALG_HMAC 1
#define PSA_WANT_ALG_SHA_256 1
#define PSA_WANT_ALG_SHA_384 1
#define PSA_WANT_ALG_TLS12_PRF 1
#define PSA_WANT_ALG_TLS12_PSK_TO_MS 1
// Only to verify: one of the roots of Let's Encrypt is RSA
#define PSA_WANT_ALG_RSA_PKCS1V15_SIGN 1

#define PSA_WANT_ECC_SECP_R1_256 1
#define PSA_WANT_ECC_SECP_R1_384 1

#define PSA_WANT_KEY_TYPE_AES 1
#define PSA_WANT_KEY_TYPE_CHACHA20 1
#define PSA_WANT_KEY_TYPE_DERIVE 1
#define PSA_WANT_KEY_TYPE_HMAC 1
#define PSA_WANT_KEY_TYPE_RAW_DATA 1
#define PSA_WANT_KEY_TYPE_RSA_PUBLIC_KEY 1
// Without it, Mbed TLS doesn't recognize the RSA signatures of the certificates either
#define PSA_WANT_KEY_TYPE_RSA_KEY_PAIR_BASIC 1
#define PSA_WANT_KEY_TYPE_ECC_PUBLIC_KEY 1
#define PSA_WANT_KEY_TYPE_ECC_KEY_PAIR_BASIC 1
#define PSA_WANT_KEY_TYPE_ECC_KEY_PAIR_IMPORT 1
#define PSA_WANT_KEY_TYPE_ECC_KEY_PAIR_EXPORT 1
#define PSA_WANT_KEY_TYPE_ECC_KEY_PAIR_GENERATE 1

#define MBEDTLS_PSA_CRYPTO_C
#define MBEDTLS_CTR_DRBG_C
// The random numbers come from mbedtls_platform_get_entropy(), which each platform defines
#define MBEDTLS_PSA_DRIVER_GET_ENTROPY

#define MBEDTLS_PLATFORM_C
#define MBEDTLS_HAVE_TIME
// Without this, the dates of the certificates would not be checked
#define MBEDTLS_HAVE_TIME_DATE
#ifdef __3DS__
// Mbed TLS doesn't know this platform, so the app defines mbedtls_ms_time()
#define MBEDTLS_PLATFORM_MS_TIME_ALT
// The clock of the console is local time, so the app gives a better one
#define MBEDTLS_PLATFORM_TIME_ALT
#endif

#define MBEDTLS_MD_C
#define MBEDTLS_PK_C
#define MBEDTLS_PK_PARSE_C
#define MBEDTLS_ASN1_PARSE_C
#define MBEDTLS_ASN1_WRITE_C
#define MBEDTLS_BASE64_C
#define MBEDTLS_PEM_PARSE_C

#define MBEDTLS_HAVE_ASM
#define MBEDTLS_ECP_NIST_OPTIM
