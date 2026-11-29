
// lib/nimbus-sms.ts

export async function sendOtpSms(
  phoneNumber: string,
  otp: string,
  schoolName: string
) {
  const userId = process.env.NIMBUS_USER_ID as string;
  const password = process.env.NIMBUS_PASSWORD as string;
  const senderId = process.env.NIMBUS_SENDER_ID as string;
  const entityId = process.env.NIMBUS_ENTITY_ID as string;
  const templateId = process.env.NIMBUS_TEMPLATE_ID as string;

  if (!schoolName?.trim()) {
    console.error("School name is missing for OTP SMS.");
    return {
      success: false,
      error: "School name is missing."
    };
  }

  const message = `Your mobile verification OTP is ${otp} for ${schoolName.trim()}. It is valid for 10 minutes. Do not share this OTP with anyone.\n- SARAF WORLDSPHERE AI SERVICES`;

  const encodedMessage = encodeURIComponent(message);

  const apiUrl =
    `http://nimbusit.biz/api/SmsApi/SendSingleApi?UserID=${encodeURIComponent(userId)}` +
    `&Password=${encodeURIComponent(password)}` +
    `&SenderID=${encodeURIComponent(senderId)}` +
    `&Phno=${encodeURIComponent(phoneNumber)}` +
    `&Msg=${encodedMessage}` +
    `&EntityID=${encodeURIComponent(entityId)}` +
    `&TemplateID=${encodeURIComponent(templateId)}`;

  try {
    const response = await fetch(apiUrl, {
      method: "GET",
      cache: "no-store"
    });

    const data = await response.text();

    return {
      success: response.ok,
      data
    };
  } catch (error) {
    console.error("Failed to send OTP:", error);

    return {
      success: false,
      error
    };
  }
}
