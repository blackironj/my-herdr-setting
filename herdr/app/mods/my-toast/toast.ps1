param(
    [string]$Title = 'Herdr',
    [string]$Body = ''
)

$ErrorActionPreference = 'Stop'

[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

$safeTitle = [Security.SecurityElement]::Escape($Title.Replace("`r", ' ').Replace("`n", ' '))
$safeBody = [Security.SecurityElement]::Escape($Body.Replace("`r", ' ').Replace("`n", ' '))

$xml = [Windows.Data.Xml.Dom.XmlDocument]::new()
$xml.LoadXml("<toast><visual><binding template=`"ToastGeneric`"><text>$safeTitle</text><text>$safeBody</text></binding></visual></toast>")
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Herdr').Show($toast)
