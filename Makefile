export DEMO_MODE ?= true
.PHONY: up down seed test e2e logs reset
up:     ; docker compose up -d --build --wait
down:   ; docker compose down
seed:   ; docker compose exec api node dist/seed.js
TESTDB=sp-test-mongo
test:
	@docker rm -f $(TESTDB) >/dev/null 2>&1; \
	docker run -d --name $(TESTDB) -p 127.0.0.1:27099:27017 mongo:7.0 --replSet rs0 --bind_ip_all >/dev/null && \
	until docker exec $(TESTDB) mongosh --quiet --eval "try{rs.status().ok}catch(e){rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}).ok}" 2>/dev/null | grep -q 1; do sleep 1; done; \
	until docker exec $(TESTDB) mongosh --quiet --eval "db.hello().isWritablePrimary" 2>/dev/null | grep -q true; do sleep 1; done; \
	(cd api && npm ci --silent && TEST_MONGO_URL="mongodb://localhost:27099/?directConnection=true" npm test); rc=$$?; \
	docker rm -f $(TESTDB) >/dev/null; [ $$rc -eq 0 ] || exit $$rc; \
	docker compose up -d --build --wait docs && docker compose exec -T docs python -m pytest -q
e2e:    ; ENABLE_DEV_CLOCK=true docker compose up -d --build --wait mongo api web && scripts/e2e.sh
logs:   ; docker compose logs -f --tail=100
reset:  ; docker compose down -v
