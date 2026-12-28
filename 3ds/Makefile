.SUFFIXES:

ifeq ($(strip $(DEVKITARM)),)
$(error "Set DEVKITARM in your environment: export DEVKITARM=<path>/devkitARM")
endif

TOPDIR ?= $(CURDIR)
include $(DEVKITARM)/3ds_rules

TARGET		:=	gitaway
BUILD		:=	build
SOURCES		:=	source source/core source/app

APP_TITLE	:=	gitaway
APP_DESCRIPTION	:=	Code and git diff viewer
APP_AUTHOR	:=	KoyFC

ARCH		:=	-march=armv6k -mtune=mpcore -mfloat-abi=hard -mtp=soft
CXXFLAGS	:=	-g -Wall -Wextra -O2 -mword-relocations -ffunction-sections \
			$(ARCH) $(INCLUDE) -D__3DS__ $(MBEDTLS_FLAGS) -fno-rtti -fno-exceptions -std=gnu++20
LDFLAGS		=	-specs=3dsx.specs -g $(ARCH) -Wl,-Map,$(notdir $*.map)

LIBS		:=	-lcitro2d -lcitro3d -lts3ds -lmbedtls -lmbedx509 -ltfpsacrypto -lctru -lm
LIBDIRS		:=	$(CTRULIB) $(TOPDIR)/deps/3ds $(TOPDIR)/deps/libts3ds

# This Makefile runs twice: first here, then again inside build/.
ifneq ($(BUILD),$(notdir $(CURDIR)))

export OUTPUT	:=	$(CURDIR)/$(TARGET)
export TOPDIR	:=	$(CURDIR)
export VPATH	:=	$(foreach dir,$(SOURCES),$(CURDIR)/$(dir))
export DEPSDIR	:=	$(CURDIR)/$(BUILD)
export LD	:=	$(CXX)

CPPFILES	:=	$(foreach dir,$(SOURCES),$(notdir $(wildcard $(dir)/*.cpp)))
export OFILES	:=	$(CPPFILES:.cpp=.o)

export INCLUDE	:=	$(foreach dir,$(SOURCES),-I$(CURDIR)/$(dir)) \
			$(foreach dir,$(LIBDIRS),-I$(dir)/include)
export LIBPATHS	:=	$(foreach dir,$(LIBDIRS),-L$(dir)/lib)

# Its headers need to know the options it was built with
export MBEDTLS_FLAGS	:=	-DMBEDTLS_CONFIG_FILE='"$(CURDIR)/mbedtls/mbedtls_config.h"' \
			-DTF_PSA_CRYPTO_CONFIG_FILE='"$(CURDIR)/mbedtls/crypto_config.h"'

export _3DSXFLAGS += --smdh=$(OUTPUT).smdh

# The code in source/core doesn't use the console, so it can be tested on the PC.
HOSTCXX		?=	g++
TEST_SOURCES	:=	$(wildcard source/core/*.cpp tests/*.cpp)

.PHONY: all test pair-client deps clean

all: deps/libts3ds/version
	@mkdir -p $(BUILD)
	@$(MAKE) --no-print-directory -C $(BUILD) -f $(CURDIR)/Makefile

test: deps/pc/version
	@mkdir -p $(BUILD)
	@$(HOSTCXX) -std=gnu++20 -g -Wall -Wextra $(TEST_FLAGS) \
		$(MBEDTLS_FLAGS) -isystem deps/pc/include -Isource/core $(TEST_SOURCES) \
		-Ldeps/pc/lib -lmbedtls -lmbedx509 -ltfpsacrypto -o $(BUILD)/tests
	@$(BUILD)/tests

# Pairs from the PC, to try the server against the code of the console
pair-client: deps/pc/version
	@mkdir -p $(BUILD)
	@$(HOSTCXX) -std=gnu++20 -g -Wall -Wextra $(TEST_FLAGS) \
		$(MBEDTLS_FLAGS) -isystem deps/pc/include -Isource/core $(wildcard source/core/*.cpp) \
		tests/tools/pair_client.cpp tests/mbedtls_platform.cpp \
		-Ldeps/pc/lib -lmbedtls -lmbedx509 -ltfpsacrypto -o $(BUILD)/pair_client

# Downloaded and built only once, unless their options or changes do
deps: deps/libts3ds/version deps/pc/version

deps/libts3ds/version: libts3ds/build.sh libts3ds/gitaway.patch deps/3ds/version
	@echo "Building libts3ds..."
	@libts3ds/build.sh

deps/%/version: mbedtls/build.sh mbedtls/mbedtls_config.h mbedtls/crypto_config.h
	@echo "Building Mbed TLS ($*)..."
	@mbedtls/build.sh $*

clean:
	@rm -rf $(BUILD) $(OUTPUT).3dsx $(OUTPUT).smdh $(OUTPUT).elf

else

$(OUTPUT).3dsx	:	$(OUTPUT).elf $(OUTPUT).smdh

$(OUTPUT).elf	:	$(OFILES)

-include $(DEPSDIR)/*.d

endif
