# n8n-nodes-base.gmail

Parameter definitions as reported by the owner's n8n instance (2026-11-12, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

```typescript
/**
 * Gmail Node - Version 2.2
 * Discriminator: resource=message, operation=send
 */


interface Credentials {
  googleApi: CredentialReference;
  gmailOAuth2: CredentialReference;
}

export type GmailV22MessageSendParams = {
  resource: 'message';
  operation: 'send';
  authentication?: 'oAuth2' | 'serviceAccount' | Expression<string>;
/**
 * The email addresses of the recipients. Multiple addresses can be separated by a comma. e.g. jay@getsby.com, jon@smith.com.
 */
    sendTo: string | Expression<string>;
/**
 * Subject
 */
    subject: string | Expression<string>;
/**
 * Email Type
 * @default html
 */
    emailType?: 'text' | 'html';
/**
 * Message
 */
    message: string | Expression<string>;
/**
 * Options
 * @default {}
 */
    options?: {
    /** Whether to include the phrase “This email was sent automatically with n8n” to the end of the email
     * @default true
     */
    appendAttribution?: boolean | Expression<boolean>;
    /** Array of supported attachments to add to the message
     * @default {}
     */
    attachmentsUi?: {
        /** Attachment Binary
     */
    attachmentsBinary?: Array<{
      /** Add the field name from the input node. Multiple properties can be set separated by comma.
       * @hint The name of the field with the attachment in the node input
       * @default data
       */
      property?: string | Expression<string>;
    }>;
  };
    /** The email addresses of the blind copy recipients. Multiple addresses can be separated by a comma. e.g. jay@getsby.com, jon@smith.com.
     */
    bccList?: string | Expression<string>;
    /** The email addresses of the copy recipients. Multiple addresses can be separated by a comma. e.g. jay@getsby.com, jon@smith.com.
     */
    ccList?: string | Expression<string>;
    /** The name that will be shown in recipients' inboxes
     */
    senderName?: string | Expression<string>;
    /** The email address that the reply message is sent to
     */
    replyTo?: string | Expression<string>;
    /** Whether to reply to the sender only or to the entire list of recipients
     * @default false
     */
    replyToSenderOnly?: boolean | Expression<boolean>;
  };
};

export type GmailV22MessageSendOutput = {
  id?: string;
  labelIds?: Array<string>;
  threadId?: string;
};

export type GmailV22MessageSendNode = {
  type: 'n8n-nodes-base.gmail';
  version: 2.2;
  config: NodeConfig<GmailV22MessageSendParams> & { credentials?: Credentials };
  output?: Items<GmailV22MessageSendOutput>;
};
```

---

```typescript
/**
 * Gmail Node - Version 2.2
 * Discriminator: resource=message, operation=getAll
 */


interface Credentials {
  googleApi: CredentialReference;
  gmailOAuth2: CredentialReference;
}

export type GmailV22MessageGetAllParams = {
  resource: 'message';
  operation: 'getAll';
  authentication?: 'oAuth2' | 'serviceAccount' | Expression<string>;
/**
 * Whether to return all results or only up to a given limit
 * @default false
 */
    returnAll?: boolean | Expression<boolean>;
/**
 * Max number of results to return
 * @displayOptions.show { returnAll: [false] }
 * @default 50
 */
    limit?: number | Expression<number>;
/**
 * Whether to return a simplified version of the response instead of the raw data
 * @builderHint Keep true by default. True returns one flat item for each message. The sender is the string `$json.From`, for example "Sara Chen &lt;sara@example.com&gt;". The item also has `To`, `Cc`, `Bcc`, `Subject`, `snippet`, `labels`, `id` and `threadId`. It has no message body. False returns the parsed email. The sender is the object `$json.from`: read the address with `$json.from.value[0].address`, or parse the full header line `$json.headers.from`, for example "From: Sara Chen &lt;sara@example.com&gt;". The body is in `$json.text`, `$json.html` and `$json.textAsHtml`. With false, `$json.From` is undefined. With either setting, `$json.from` is not a string. To filter or route by sender, keep true. Set false only when the workflow needs the message body or the attachments, for example for AI classification or summarization. To get the attachments, also turn on the `downloadAttachments` option. False uses much more memory and often causes out-of-memory crashes.
 * @default true
 */
    simple?: boolean | Expression<boolean>;
/**
 * Filters
 * @default {}
 */
    filters?: {
    /** Whether to include messages from SPAM and TRASH in the results
     * @default false
     */
    includeSpamTrash?: boolean | Expression<boolean>;
    /** Only return messages with labels that match all of the specified label IDs. Choose from the list, or specify IDs using an &lt;a href="https://docs.n8n.io/code/expressions/"&gt;expression&lt;/a&gt;.
     * @loadOptionsMethod getLabels
     * @default []
     */
    labelIds?: string[];
    /** Only return messages matching the specified query
     * @hint Use the same format as in the Gmail search box. &lt;a href="https://support.google.com/mail/answer/7190?hl=en"&gt;More info&lt;/a&gt;.
     */
    q?: string | Expression<string>;
    /** Read Status
     * @hint Filter emails by whether they have been read or not
     * @default unread
     */
    readStatus?: 'both' | 'unread' | 'read' | Expression<string>;
    /** Get all emails received after the specified date. In an expression you can set date using string in ISO format or a timestamp in miliseconds.
     */
    receivedAfter?: string | Expression<string>;
    /** Get all emails received before the specified date. In an expression you can set date using string in ISO format or a timestamp in miliseconds.
     */
    receivedBefore?: string | Expression<string>;
    /** Sender name or email to filter by
     * @hint Enter an email or part of a sender name
     */
    sender?: string | Expression<string>;
  };
/**
 * Options
 * @displayOptions.hide { simple: [true] }
 * @default {}
 */
    options?: {
    /** Prefix for name of the binary property to which to write the attachment. An index starting with 0 will be added. So if name is 'attachment_' the first attachment is saved to 'attachment_0'.
     * @default attachment_
     */
    dataPropertyAttachmentsPrefixName?: string | Expression<string>;
    /** Whether the email's attachments will be downloaded and included in the output
     * @default false
     */
    downloadAttachments?: boolean | Expression<boolean>;
  };
};

export type GmailV22MessageGetAllOutput = {
  Bcc?: string;
  Cc?: string;
  From?: string;
  Subject?: string;
  To?: string;
  historyId?: string;
  id?: string;
  internalDate?: string;
  labels?: Array<{
    id?: string;
    name?: string;
  }>;
  payload?: {
    mimeType?: string;
  };
  sizeEstimate?: number;
  snippet?: string;
  threadId?: string;
};

export type GmailV22MessageGetAllSimpleFalseOutput = {
  bcc?: {
    html?: string;
    text?: string;
    value?: Array<{
      address?: string;
      name?: string;
    }>;
  };
  cc?: {
    html?: string;
    text?: string;
    value?: Array<{
      address?: string;
      name?: string;
    }>;
  };
  date?: string;
  from?: {
    html?: string;
    text?: string;
    value?: Array<{
      address?: string;
      name?: string;
    }>;
  };
  headers?: {
    'arc-authentication-results'?: string;
    'arc-message-signature'?: string;
    'arc-seal'?: string;
    'authentication-results'?: string;
    'content-type'?: string;
    date?: string;
    'delivered-to'?: string;
    'dkim-signature'?: string;
    from?: string;
    'message-id'?: string;
    'mime-version'?: string;
    received?: string;
    'received-spf'?: string;
    'return-path'?: string;
    subject?: string;
    to?: string;
    'x-gm-features'?: string;
    'x-gm-gg'?: string;
    'x-gm-message-state'?: string;
    'x-google-dkim-signature'?: string;
    'x-google-smtp-source'?: string;
    'x-received'?: string;
    [key: string]: string | undefined;
  };
  html?: string | boolean;
  id?: string;
  inReplyTo?: string;
  labelIds?: Array<string>;
  messageId?: string;
  references?: Array<string>;
  replyTo?: {
    html?: string;
    text?: string;
    value?: Array<{
      address?: string;
      name?: string;
    }>;
  };
  sizeEstimate?: number;
  subject?: string;
  text?: string;
  textAsHtml?: string;
  threadId?: string;
  to?: {
    html?: string;
    text?: string;
    value?: Array<{
      address?: string;
      name?: string;
    }>;
  };
};

export type GmailV22MessageGetAllSimpleTrueNode = {
  type: 'n8n-nodes-base.gmail';
  version: 2.2;
  config: NodeConfig<GmailV22MessageGetAllParams & { simple?: true }> & { credentials?: Credentials };
  output?: Items<GmailV22MessageGetAllOutput>;
};

export type GmailV22MessageGetAllSimpleFalseNode = {
  type: 'n8n-nodes-base.gmail';
  version: 2.2;
  config: NodeConfig<GmailV22MessageGetAllParams & { simple: false }> & { credentials?: Credentials };
  output?: Items<GmailV22MessageGetAllSimpleFalseOutput>;
};

export type GmailV22MessageGetAllSimpleExpressionNode = {
  type: 'n8n-nodes-base.gmail';
  version: 2.2;
  config: NodeConfig<GmailV22MessageGetAllParams & { simple: Expression<boolean> }> & { credentials?: Credentials };
  output?: Items<GmailV22MessageGetAllOutput | GmailV22MessageGetAllSimpleFalseOutput>;
};

export type GmailV22MessageGetAllNode =
  | GmailV22MessageGetAllSimpleTrueNode
  | GmailV22MessageGetAllSimpleFalseNode
  | GmailV22MessageGetAllSimpleExpressionNode;
```

---
