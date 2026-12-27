#pragma once

// Mbed TLS with only what the app uses: a TLS 1.2 client that verifies certificates.
// What is not here is not in the app, so its bugs aren't either.

#define MBEDTLS_CONFIG_VERSION 0x04000000

#define MBEDTLS_SSL_TLS_C
#define MBEDTLS_SSL_CLI_C
#define MBEDTLS_SSL_PROTO_TLS1_2
#define MBEDTLS_KEY_EXCHANGE_ECDHE_ECDSA_ENABLED
// With the server of gitaway in the local network
#define MBEDTLS_KEY_EXCHANGE_ECDHE_PSK_ENABLED
// Only for the tests on the PC, which need the other end
#ifndef __3DS__
#define MBEDTLS_SSL_SRV_C
#endif
#define MBEDTLS_SSL_SERVER_NAME_INDICATION
#define MBEDTLS_SSL_EXTENDED_MASTER_SECRET
#define MBEDTLS_SSL_KEEP_PEER_CERTIFICATE

#define MBEDTLS_X509_USE_C
#define MBEDTLS_X509_CRT_PARSE_C

// The server can send records of 16 KiB, but the requests are small
#define MBEDTLS_SSL_IN_CONTENT_LEN 16384
#define MBEDTLS_SSL_OUT_CONTENT_LEN 4096
