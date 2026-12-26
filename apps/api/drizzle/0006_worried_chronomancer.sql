CREATE TABLE "budget_advice" (
  "user_id" uuid NOT NULL,
  "week_start" date NOT NULL,
  "fingerprint" varchar(64) NOT NULL,
  "model" varchar(80) NOT NULL,
  "prompt_version" varchar(20) NOT NULL,
  "advice" varchar(3000) NOT NULL,
  "generated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "budget_advice_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE "chat_turns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "client_request_id" uuid NOT NULL,
  "request_hash" varchar(64) NOT NULL,
  "user_text" varchar(2000) NOT NULL,
  "assistant_text" varchar(4000) NOT NULL,
  "facts" jsonb,
  "proposal_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "chat_turns_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
  CONSTRAINT "chat_turns_user_id_proposal_id_proposals_user_id_id_fk" FOREIGN KEY ("user_id","proposal_id") REFERENCES "public"."proposals"("user_id","id") ON DELETE no action ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX "budget_advice_owner_week" ON "budget_advice" USING btree ("user_id","week_start");
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_turn_request" ON "chat_turns" USING btree ("user_id","client_request_id");
--> statement-breakpoint
CREATE INDEX "chat_turn_owner_created" ON "chat_turns" USING btree ("user_id","created_at");
