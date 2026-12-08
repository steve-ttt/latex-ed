.PHONY: all test e2e build run clean install

BINARY_NAME=latex-editor
INSTALL_DIR?=$(HOME)/bin
PORT?=8081

all: test build

test:
	go test -v -race ./...
	node --test test/*.test.mjs

# End-to-end browser test (real server, Chromium + Firefox, click/type/save on
# a large tab-heavy .tex file). Separate from `make test` so each can be run
# on its own; CI runs both.
e2e:
	node --test e2e/*.e2e.mjs

build:
	go build -o bin/$(BINARY_NAME) ./cmd/latex-editor

install: build
	mkdir -p $(INSTALL_DIR)
	cp bin/$(BINARY_NAME) $(INSTALL_DIR)/$(BINARY_NAME)

run: build
	./bin/$(BINARY_NAME) -port $(PORT)

clean:
	rm -rf bin/ .latex-cache/
