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
			$(ARCH) $(INCLUDE) -D__3DS__ -fno-rtti -fno-exceptions -std=gnu++20
LDFLAGS		=	-specs=3dsx.specs -g $(ARCH) -Wl,-Map,$(notdir $*.map)

LIBS		:=	-lcitro2d -lcitro3d -lctru -lm
LIBDIRS		:=	$(CTRULIB)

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

export _3DSXFLAGS += --smdh=$(OUTPUT).smdh

# The code in source/core doesn't use the console, so it can be tested on the PC.
HOSTCXX		?=	g++
TEST_SOURCES	:=	$(wildcard source/core/*.cpp tests/*.cpp)

.PHONY: all test clean

all:
	@mkdir -p $(BUILD)
	@$(MAKE) --no-print-directory -C $(BUILD) -f $(CURDIR)/Makefile

test:
	@mkdir -p $(BUILD)
	@$(HOSTCXX) -std=gnu++20 -g -Wall -Wextra $(TEST_FLAGS) \
		-Isource/core $(TEST_SOURCES) -o $(BUILD)/tests
	@$(BUILD)/tests

clean:
	@rm -rf $(BUILD) $(OUTPUT).3dsx $(OUTPUT).smdh $(OUTPUT).elf

else

$(OUTPUT).3dsx	:	$(OUTPUT).elf $(OUTPUT).smdh

$(OUTPUT).elf	:	$(OFILES)

-include $(DEPSDIR)/*.d

endif
