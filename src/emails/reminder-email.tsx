import { Heading, Text } from "@react-email/components";
import * as React from "react";
import {
  EmailLayout,
  headingStyle,
  textStyle,
} from "./components/email-layout";

// The reminder the user asked to be nudged about. `whenLabel` is the scheduled
// time already formatted in the user's own time zone, so the template stays dumb.
export default function ReminderEmail({
  title,
  body,
  whenLabel,
  name,
}: {
  title: string;
  body?: string | null;
  whenLabel: string;
  name?: string;
}) {
  return (
    <EmailLayout preview={title}>
      <Heading style={headingStyle}>{title}</Heading>
      <Text style={textStyle}>
        {name ? `Hi ${name}, ` : ""}here&apos;s the reminder you set for{" "}
        <strong>{whenLabel}</strong>.
      </Text>
      {body ? <Text style={textStyle}>{body}</Text> : null}
    </EmailLayout>
  );
}

ReminderEmail.PreviewProps = {
  title: "Call the dentist",
  body: "Ask about the appointment next week.",
  whenLabel: "Thu, 5 Nov, 9:00 am",
  name: "Sam",
};
