// What Mbed TLS asks of the platform, which on the console is in the app
#include <psa/crypto.h>

#include <mbedtls/platform.h>
#include <sys/random.h>

extern "C" int mbedtls_platform_get_entropy(psa_driver_get_entropy_flags_t flags, size_t* bits, unsigned char* data,
	size_t size)
{
	if (flags != 0 || getrandom(data, size, 0) != static_cast<ssize_t>(size))
		return PSA_ERROR_INSUFFICIENT_ENTROPY;
	*bits = size * 8;
	return PSA_SUCCESS;
}
