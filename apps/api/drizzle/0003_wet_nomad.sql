ALTER TABLE "proposals" ADD CONSTRAINT "proposals_owner_id" UNIQUE("user_id","id");
--> statement-breakpoint
CREATE TABLE "gmail_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"encrypted_refresh_token" text,
	"status" varchar(20) DEFAULT 'disconnected' NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"label_id" varchar(255),
	"label_name" varchar(255),
	"account_id" uuid,
	"connected_at" timestamp with time zone,
	CONSTRAINT "gmail_owner" UNIQUE("user_id"),
	CONSTRAINT "gmail_owner_id" UNIQUE("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "import_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"gmail_message_id" varchar(255) NOT NULL,
	"status" varchar(24) NOT NULL,
	"reason" varchar(80) NOT NULL,
	"subject" varchar(200) DEFAULT '' NOT NULL,
	"excerpt" varchar(2000) DEFAULT '' NOT NULL,
	"parser_version" varchar(40) NOT NULL,
	"proposal_id" uuid,
	"reference_hash" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"client_request_id" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'queued' NOT NULL,
	"start_date" date NOT NULL,
	"timezone" varchar(80) NOT NULL,
	"page_token" text,
	"pending_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"listing_done" integer DEFAULT 0 NOT NULL,
	"scanned" integer DEFAULT 0 NOT NULL,
	"staged" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"run_scanned" integer DEFAULT 0 NOT NULL,
	"retries" integer DEFAULT 0 NOT NULL,
	"error_code" varchar(40),
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_owner_id" UNIQUE("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "gmail_connections" ADD CONSTRAINT "gmail_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gmail_connections" ADD CONSTRAINT "gmail_connections_user_id_account_id_accounts_user_id_id_fk" FOREIGN KEY ("user_id","account_id") REFERENCES "public"."accounts"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_messages" ADD CONSTRAINT "import_messages_user_id_connection_id_gmail_connections_user_id_id_fk" FOREIGN KEY ("user_id","connection_id") REFERENCES "public"."gmail_connections"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_messages" ADD CONSTRAINT "import_messages_user_id_proposal_id_proposals_user_id_id_fk" FOREIGN KEY ("user_id","proposal_id") REFERENCES "public"."proposals"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_user_id_connection_id_gmail_connections_user_id_id_fk" FOREIGN KEY ("user_id","connection_id") REFERENCES "public"."gmail_connections"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_gmail_id" ON "import_messages" USING btree ("user_id","connection_id","gmail_message_id");--> statement-breakpoint
CREATE INDEX "import_owner_created" ON "import_messages" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sync_request" ON "sync_jobs" USING btree ("user_id","client_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sync_active_connection" ON "sync_jobs" USING btree ("connection_id") WHERE "sync_jobs"."status" IN ('queued','running','paused');--> statement-breakpoint
CREATE INDEX "sync_runnable" ON "sync_jobs" USING btree ("status","next_attempt_at");--> statement-breakpoint
