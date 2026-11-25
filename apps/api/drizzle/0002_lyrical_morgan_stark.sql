CREATE TABLE "obligation_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"amount_centavos" bigint NOT NULL,
	"client_request_id" uuid NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_positive" CHECK ("obligation_payments"."amount_centavos" > 0 AND "obligation_payments"."amount_centavos" <= 9000000000000)
);
--> statement-breakpoint
CREATE TABLE "obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" varchar(100) NOT NULL,
	"amount_due_centavos" bigint NOT NULL,
	"due_date" date NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"client_request_id" uuid NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "obligations_owner_id" UNIQUE("user_id","id"),
	CONSTRAINT "obligation_amount" CHECK ("obligations"."amount_due_centavos" > 0 AND "obligations"."amount_due_centavos" <= 9000000000000)
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"origin" varchar(12) NOT NULL,
	"source_label" varchar(100) NOT NULL,
	"source_key" varchar(255),
	"source_excerpt" varchar(2000) DEFAULT '' NOT NULL,
	"action" jsonb NOT NULL,
	"status" varchar(12) DEFAULT 'pending' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"client_request_id" uuid NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"execution_key" uuid DEFAULT gen_random_uuid() NOT NULL,
	"approval_key" uuid,
	"approved_from_version" integer,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proposal_status" CHECK ("proposals"."status" IN ('pending','approved','rejected')),
	CONSTRAINT "proposal_origin" CHECK ("proposals"."origin" IN ('manual','email','chat'))
);
--> statement-breakpoint
ALTER TABLE "obligation_payments" ADD CONSTRAINT "obligation_payments_user_id_obligation_id_obligations_user_id_id_fk" FOREIGN KEY ("user_id","obligation_id") REFERENCES "public"."obligations"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligation_payments" ADD CONSTRAINT "obligation_payments_user_id_transaction_id_transactions_user_id_id_fk" FOREIGN KEY ("user_id","transaction_id") REFERENCES "public"."transactions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_request" ON "obligation_payments" USING btree ("user_id","client_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_obligation_transaction" ON "obligation_payments" USING btree ("user_id","obligation_id","transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "obligations_request" ON "obligations" USING btree ("user_id","client_request_id");--> statement-breakpoint
CREATE INDEX "obligations_owner_due" ON "obligations" USING btree ("user_id","due_date");--> statement-breakpoint
CREATE UNIQUE INDEX "proposals_request" ON "proposals" USING btree ("user_id","client_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "proposals_source" ON "proposals" USING btree ("user_id","origin","source_key");--> statement-breakpoint
CREATE INDEX "proposals_owner_status" ON "proposals" USING btree ("user_id","status");